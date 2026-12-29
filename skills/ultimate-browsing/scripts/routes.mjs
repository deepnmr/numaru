// Ways to the same content: other forms of the address, other Referer values, and copies held by archives and readers.
// Rules only; no transform or route names a site.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isOk, Verdict, validate } from "./checks.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const withHost = (url, host) => {
	const next = new URL(url);
	next.hostname = host;
	return next.href;
};

/**
 * Address transforms. Each returns a new address or null when it does not apply. Keep them domain agnostic, and add one
 * only after it helped on two unrelated sites.
 *   mobile_subdomain  www.example.com -> m.example.com
 *   am_prefix         example.com -> m.example.com (hosts of at most two labels, without www)
 *   drop_www          www.example.com -> example.com
 */
export const TRANSFORMS = {
	original: (url) => url,
	mobile_subdomain: (url) => {
		const host = new URL(url).hostname;
		return host.startsWith("www.") ? withHost(url, `m.${host.slice(4)}`) : null;
	},
	am_prefix: (url) => {
		const host = new URL(url).hostname;
		if (!host || host.startsWith("m.") || host.startsWith("www.") || host.split(".").length > 2) return null;
		return withHost(url, `m.${host}`);
	},
	drop_www: (url) => {
		const host = new URL(url).hostname;
		return host.startsWith("www.") ? withHost(url, host.slice(4)) : null;
	},
};

/** [name, address] for each transform in order that applies, without repeating an address. */
export function transformed(url, order) {
	const seen = new Set();
	const out = [];
	for (const name of order) {
		const apply = TRANSFORMS[name];
		if (!apply) throw new Error(`unknown transform ${name}; known: ${Object.keys(TRANSFORMS).join(", ")}`);
		const next = apply(url);
		if (next === null || seen.has(next)) continue;
		seen.add(next);
		out.push([name, next]);
	}
	return out;
}

export const REFERERS = {
	self_root: (url) => `${new URL(url).origin}/`,
	google_search: () => "https://www.google.com/",
	none: () => "",
};

export const STALE_DAYS = 90;

/** Entries without a valid last_verified, or older than STALE_DAYS, are stale. */
export function isStale(entry, today = new Date()) {
	const verified = typeof entry?.last_verified === "string" ? new Date(`${entry.last_verified}T00:00:00Z`) : null;
	if (!verified || Number.isNaN(verified.getTime())) return true;
	return (today.getTime() - verified.getTime()) / 86_400_000 > STALE_DAYS;
}

export const DEFAULT_SURROGATES = Object.freeze({
	wayback: {
		kind: "archive",
		trust: "archive",
		enabled: true,
		last_verified: "2026-08-09",
		discovery: {
			url: "https://archive.org/wayback/available?url={target}",
			flag_pointer: "archived_snapshots.closest.available",
			snapshot_url_pointer: "archived_snapshots.closest.url",
			snapshot_timestamp_pointer: "archived_snapshots.closest.timestamp",
		},
		min_body_bytes: 3072,
	},
});

export function loadSurrogates(path = join(here, "data", "surrogates.json")) {
	try {
		const loaded = JSON.parse(readFileSync(path, "utf8"));
		const usable = Object.fromEntries(Object.entries(loaded ?? {}).filter(([name, entry]) => !name.startsWith("_") && typeof entry === "object" && entry !== null));
		return Object.keys(usable).length ? usable : { ...DEFAULT_SURROGATES };
	} catch {
		return { ...DEFAULT_SURROGATES };
	}
}

const pointer = (value, dotted) => dotted.split(".").reduce((at, key) => (at !== null && typeof at === "object" ? at[key] : undefined), value);
const provenanceOf = (kind) => (kind === "archive" ? "snapshot" : kind === "proxy" ? "proxy" : "live");

function skipReason(entry, allowProxy, env) {
	const kind = entry.kind ?? "archive";
	if (kind === "proxy" && !allowProxy) return "proxy_requires_allow_proxy_flag";
	if (entry.enabled_env && !env[entry.enabled_env]) return `missing_env:${entry.enabled_env}`;
	if (entry.enabled === false && kind !== "proxy") return "disabled";
	return null;
}

const attempt = (name, url, fields = {}) => ({ phase: "surrogate", executor: `surrogate_${name}`, url, url_transform: "original", impersonate: null, referer: "", status: 0, body_size: 0, verdict: Verdict.UNKNOWN, reasons: [], elapsed_s: 0, error: null, ...fields });
const seconds = (started) => Math.round((Date.now() - started) / 1000 * 1000) / 1000;

/**
 * Phase 2.5: asks the registry, fresh entries first, for a copy of `target`. Each copy is validated with the target's host
 * known, so an interstitial or a redirect stub is refused instead of reported as content. A proxy never gets credentials.
 * `get(url, headers)` resolves to `{ status, text, headers, cookies, url }`.
 */
/** Whether everybody can reach this host. Nobody has a copy of any other, and its name is nobody's business. */
function isPublic(address) {
	const host = new URL(address).hostname.toLowerCase().replace(/^\[|\]$|\.$/g, "");
	if (host.includes(":")) return !/^(?:::1?$|::ffff:|f[cd]|fe[89ab])/.test(host);
	if (/^\d+(?:\.\d+){3}$/.test(host)) return !/^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
	return host.includes(".") && !/\.(?:localhost|local|internal|intranet|lan|home|corp|test|example|invalid|home\.arpa)$/.test(host);
}
const serviceOf = (entry) => (entry.discovery?.url ?? entry.fetch ?? "").replace("{host}", (entry.host_rotation ?? ["host.invalid"])[0]).replace("{target}", "");

export async function runSurrogates(target, { registry = loadSurrogates(), allowProxy = false, selectors, get, env = process.env } = {}) {
	const ordered = Object.entries(registry).sort(([, a], [, b]) => Number(isStale(a)) - Number(isStale(b)));
	const attempts = [];
	for (const [name, entry] of ordered) {
		const kind = entry.kind ?? "archive";
		const service = serviceOf(entry);
		const reason = skipReason(entry, allowProxy, env) ?? (service && !isPublic(target) && isPublic(service) ? "address_not_public" : undefined);
		if (reason) {
			attempts.push(attempt(name, target, { error: `skipped:${reason}` }));
			continue;
		}
		const started = Date.now();
		const headers = { Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8" };
		if (kind !== "proxy" && entry.auth_env && env[entry.auth_env]) headers.Authorization = `Bearer ${env[entry.auth_env]}`;
		let address;
		let timestamp = null;
		try {
			if (entry.discovery) {
				const found = await get(entry.discovery.url.replace("{target}", target), { Accept: headers.Accept });
				const payload = JSON.parse(found.text);
				if (!entry.discovery.flag_pointer || pointer(payload, entry.discovery.flag_pointer)) {
					address = pointer(payload, entry.discovery.snapshot_url_pointer ?? "") ?? null;
					timestamp = pointer(payload, entry.discovery.snapshot_timestamp_pointer ?? "") || null;
				}
			} else {
				const host = (entry.host_rotation ?? [null])[0];
				address = entry.fetch && !(host === null && entry.fetch.includes("{host}")) ? entry.fetch.replace("{host}", host ?? "").replace("{target}", target) : null;
			}
		} catch (error) {
			attempts.push(attempt(name, target, { error: `${error.name}:${String(error.message).slice(0, 200)}`, elapsed_s: seconds(started) }));
			continue;
		}
		if (!address) {
			attempts.push(attempt(name, target, { error: "no snapshot available", elapsed_s: seconds(started) }));
			continue;
		}
		let response;
		try {
			response = await get(address, headers);
		} catch (error) {
			attempts.push(attempt(name, address, { error: `${error.name}:${String(error.message).slice(0, 200)}`, elapsed_s: seconds(started) }));
			continue;
		}
		const body = response.text ?? "";
		const tried = attempt(name, address, { status: response.status, body_size: body.length, elapsed_s: seconds(started) });
		attempts.push(tried);
		if (response.status >= 400 || body.length < Number(entry.min_body_bytes ?? 3072)) {
			tried.error = `surrogate_unusable:status=${response.status},size=${body.length}`;
			continue;
		}
		// A service that has no copy, or asks for a CAPTCHA, answers under the address it was asked at.
		if (entry.snapshot_url && !new RegExp(entry.snapshot_url).test(String(response.url ?? address))) {
			tried.error = "no snapshot available";
			continue;
		}
		const checked = validate(response, { selectors, targetUrl: target });
		tried.verdict = checked.verdict;
		tried.reasons = checked.reasons;
		if (isOk(checked.verdict))
			return { attempts, body, meta: { provenance: provenanceOf(kind), snapshot_timestamp: kind === "archive" ? timestamp : null, trust: String(entry.trust ?? "archive"), surrogate: name } };
	}
	if (attempts.length === 0) attempts.push(attempt("none", target, { error: "no surrogate entries" }));
	return { attempts, body: "", meta: { provenance: "live", snapshot_timestamp: null, trust: "origin", surrogate: null } };
}
