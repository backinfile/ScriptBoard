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

//go:embed ui/assets/workflow-layout-worker.js
var workflowWorkerJS string

//go:embed ui/assets/workflow.js
var workflowClientJS string

//go:embed ui/assets/workflow.css
var workflowCSS string

//go:embed ui/assets/vendor/elk-0.12.0.js
var elkJS string

//go:embed ui/assets/vendor/xterm/xterm.js
var xtermJS string

//go:embed ui/assets/vendor/xterm/xterm.css
var xtermCSS string

//go:embed ui/assets/vendor/xterm/addon-fit.js
var fitJS string

//go:embed ui/assets/vendor/xterm/addon-search.js
var searchJS string

//go:embed ui/assets/remote-terminals.js
var remoteTerminalsJS string

//go:embed ui/assets/remote-files.js
var remoteFilesJS string

//go:embed ui/assets/remote-services.js
var remoteServicesJS string

//go:embed ui/assets/remote-workspace.js
var remoteWorkspaceJS string
