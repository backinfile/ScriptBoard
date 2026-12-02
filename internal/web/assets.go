package web

import _ "embed"

//go:generate go run ./internal/assetbuild

// These read-only strings are served directly from the binary.

//go:embed bundles/app.css
var appCSS string

//go:embed bundles/app.js
var appJS string

//go:embed bundles/version
var webAssetVersion string

//go:embed ui/assets/workbench.js
var workbenchJS string

//go:embed ui/assets/markdown-it.min.js
var markdownItJS string

//go:embed ui/assets/purify.min.js
var domPurifyJS string

//go:embed ui/assets/highlight.min.js
var highlightJS string

//go:embed ui/assets/highlight-powershell.min.js
var highlightPowerShellJS string

//go:embed ui/assets/highlight-dos.min.js
var highlightDOSJS string

//go:embed ui/assets/favicon.ico
var scriptboardFaviconICO string
