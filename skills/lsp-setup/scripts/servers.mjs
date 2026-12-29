const sourcekit = { command: "sourcekit-lsp", args: [], install: "part of Xcode (xcode-select --install) or of the swift.org toolchain" };

// Language servers the lsp-setup skill knows, one entry per language. `key` is the name in codetools.servers and also the
// languageId numaru sends to the server when it opens a file. The first server is the one the skill recommends.
// `local` marks an install that stays in the project folder; every other install needs the user's consent.
export const languages = [
	{
		language: "typescript", key: "typescript", extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"],
		servers: [{ command: "typescript-language-server", args: ["--stdio"], install: "npm install -D typescript typescript-language-server", local: true }],
	},
	{
		language: "python", key: "python", extensions: [".py", ".pyi"],
		servers: [
			{ command: "basedpyright-langserver", args: ["--stdio"], install: "npm install -D basedpyright", local: true },
			{ command: "pyright-langserver", args: ["--stdio"], install: "npm install -D pyright", local: true },
		],
	},
	{ language: "go", key: "go", extensions: [".go"], servers: [{ command: "gopls", args: [], install: "go install golang.org/x/tools/gopls@latest" }] },
	{ language: "rust", key: "rust", extensions: [".rs"], servers: [{ command: "rust-analyzer", args: [], install: "rustup component add rust-analyzer rust-src" }] },
	{
		language: "c-cpp", key: "cpp", extensions: [".c", ".cpp", ".cc", ".cxx", ".c++", ".h", ".hpp", ".hh", ".hxx", ".h++"],
		servers: [{ command: "clangd", args: ["--background-index", "--clang-tidy"], install: "macOS: brew install llvm | Debian/Ubuntu: apt install clangd | https://clangd.llvm.org/installation" }],
	},
	{ language: "java", key: "java", extensions: [".java"], slow: true, servers: [{ command: "jdtls", args: [], install: "macOS: brew install jdtls | https://github.com/eclipse-jdtls/eclipse.jdt.ls (needs JDK 17+)" }] },
	{ language: "kotlin", key: "kotlin", extensions: [".kt", ".kts"], slow: true, servers: [{ command: "kotlin-lsp", args: ["--stdio"], install: "release of https://github.com/Kotlin/kotlin-lsp, launcher on PATH (needs a JDK)" }] },
	{ language: "csharp", key: "csharp", extensions: [".cs"], servers: [{ command: "csharp-ls", args: [], install: "dotnet tool install -g csharp-ls (needs the .NET SDK)" }] },
	{ language: "razor", key: "razor", reference: "csharp", extensions: [".razor", ".cshtml"], servers: [{ command: "roslyn-language-server", args: ["--stdio"], install: "dotnet tool install -g roslyn-language-server --prerelease (5.8.0 or later)" }] },
	{ language: "swift", key: "swift", extensions: [".swift"], servers: [sourcekit] },
	// Entries of their own: under the key swift the server would read these files as Swift.
	{ language: "objective-c", key: "objective-c", reference: "swift", extensions: [".m"], servers: [sourcekit] },
	{ language: "objective-cpp", key: "objective-cpp", reference: "swift", extensions: [".mm"], servers: [sourcekit] },
	{ language: "ruby", key: "ruby", extensions: [".rb", ".rake", ".gemspec", ".ru"], servers: [{ command: "rubocop", args: ["--lsp"], install: "gem install rubocop, or rubocop in the Gemfile" }] },
	{ language: "php", key: "php", extensions: [".php"], servers: [{ command: "intelephense", args: ["--stdio"], install: "npm install -D intelephense", local: true }] },
	{ language: "dart", key: "dart", extensions: [".dart"], servers: [{ command: "dart", args: ["language-server", "--lsp"], install: "part of the Dart or Flutter SDK" }] },
	{ language: "elixir", key: "elixir", extensions: [".ex", ".exs"], slow: true, servers: [{ command: "elixir-ls", args: [], install: "macOS: brew install elixir-ls | release built from https://github.com/elixir-lsp/elixir-ls" }] },
	{ language: "zig", key: "zig", extensions: [".zig", ".zon"], servers: [{ command: "zls", args: [], install: "macOS: brew install zls | https://github.com/zigtools/zls (same version as zig)" }] },
	{ language: "lua", key: "lua", extensions: [".lua"], servers: [{ command: "lua-language-server", args: [], install: "macOS: brew install lua-language-server | https://github.com/LuaLS/lua-language-server" }] },
	{ language: "bash", key: "shellscript", extensions: [".sh", ".bash", ".zsh", ".ksh"], servers: [{ command: "bash-language-server", args: ["start"], install: "npm install -D bash-language-server (diagnostics need shellcheck)", local: true }] },
	{ language: "yaml", key: "yaml", extensions: [".yaml", ".yml"], servers: [{ command: "yaml-language-server", args: ["--stdio"], install: "npm install -D yaml-language-server", local: true }] },
	{ language: "terraform", key: "terraform", extensions: [".tf", ".tfvars"], servers: [{ command: "terraform-ls", args: ["serve"], install: "macOS: brew install hashicorp/tap/terraform-ls | https://github.com/hashicorp/terraform-ls (needs terraform)" }] },
	{ language: "dockerfile", key: "dockerfile", extensions: [".dockerfile"], servers: [{ command: "docker-langserver", args: ["--stdio"], install: "npm install -D dockerfile-language-server-nodejs", local: true }] },
	{ language: "haskell", key: "haskell", extensions: [".hs", ".lhs"], slow: true, servers: [{ command: "haskell-language-server-wrapper", args: ["--lsp"], install: "ghcup install hls (with ghc and cabal or stack)" }] },
	{
		language: "julia", key: "julia", extensions: [".jl"], slow: true,
		servers: [{ command: "julia", args: ["--startup-file=no", "--history-file=no", "-e", "using LanguageServer; runserver()"], install: "julia -e 'using Pkg; Pkg.add(\"LanguageServer\")' (see references/julia.md)" }],
	},
];

export const slowTimings = { timeoutMs: 60000, diagnosticsWaitMs: 10000 };
