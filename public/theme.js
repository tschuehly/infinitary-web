// Runs before first paint (no defer) so a saved choice never flashes the other theme.
let saved;
try { saved = localStorage.getItem("axr-theme"); } catch {}
document.documentElement.dataset.theme = saved || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
