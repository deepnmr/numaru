// The defects the fact ledger names, how much each weighs, and what repairs it. A blocker or a major one keeps the report in;
// a minor one is only listed.
export const CODES = {
	claim_status_invalid: ["blocker", "Check claims.md, re-index and cite only eligible claims in findings."],
	chart_value_untraceable: ["blocker", "Export the chart CSV again and check the labels and tick grid."],
	snapshot_mismatch: ["major", "Use observations from the declared collection window."],
	operand_timestamp_missing: ["major", "Record the actual collection timestamp for each operand."],
	relocated: ["minor", "Check the new source location in the refresh event."],
	unresolved_placeholder: ["blocker", "Register the fact with fact add or fact quote, or take the sentence out; a placeholder is never filled by hand."],
	pointer_label_mismatch: ["blocker", "The label is not the one of that row: check the id first, then the label."],
	value_mismatch: ["blocker", "Fill again from the source with placeholders; a filled value is never changed by hand."],
	unit_mismatch: ["blocker", "Write the unit of the row, use the whole placeholder, or derive a row in the unit you need."],
	unit_unbound: ["minor", "Use the whole placeholder, or write the unit right after the :value placeholder."],
	unit_duplicated: ["blocker", "The whole placeholder brings its unit; use :value or take the second unit out."],
	quote_not_verbatim: ["blocker", "Put the quotation in through its {{Q<n>:label}} placeholder; it is never retyped."],
	quote_anchor_unresolved: ["blocker", "Give --cut-from and --cut-to words that stand once in the sentence, in that order."],
	quote_unbound: ["blocker", "Register the quotation with fact quote and put it in through its placeholder; a source mark alone does not bind it."],
	incompatible_operands: ["blocker", "The rows do not go together in this formula (other units, or a difference of shares written as %); fix the formula or its unit."],
	derived_not_allowed: ["blocker", "The brief allows no numbers of your own; cite a row of a source, or change the brief with the requester."],
	conversion_altered_number: ["blocker", "The conversion of the page changed this number (sources/S<n>/conversion.json). Write a verified text of the page and keep it again: keep TASK <page> --text <verified.txt> --replace. Then add the fact from it."],
	snapshot_hash_mismatch: ["blocker", "The kept source is no longer what the row was read from: keep it again with --replace and add the fact again."],
	fidelity_interview_incomplete: ["blocker", "Settle the open lines of the \"## Faithful to\" block of brief.md, then run again."],
	brief_changed: ["blocker", "brief.md changed after the fill: fill again, then verify."],
	edition_unverified: ["blocker", "Run fact verify on the file you deliver, or on the one it was made from with --from."],
	fact_not_located: ["blocker", "Nothing was written. Read the source and give an anchor that stands right before the number in the same sentence."],
	fact_ambiguous: ["blocker", "Nothing was written. Give a longer anchor, or more words, so that only one place fits."],
	untraceable_number: ["major", "Put the number in through a {{F<n>:label}} placeholder of a ledger row, or declare a number of your own in figures.json; a source mark does not trace it."],
	qualifier_dropped: ["major", "The source bounds this value (up to, at least, about); use the :q placeholder or write the bound beside it."],
};

export const blocks = (code) => CODES[code][0] !== "minor";
export const defect = (code, message, more = {}) => ({ code, severity: CODES[code][0], message, fix: CODES[code][1], ...more });
export const line = ({ code, severity, message, fix }) => `- ${code} (${severity}): ${message}\n    ${fix}`;
