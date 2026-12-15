const manifestUrl = new URL("/manifest.json", window.location.origin).href;
document.querySelector(".manifest-box").textContent = manifestUrl;

for (const button of document.querySelectorAll("[data-copy-manifest]")) {
  button.addEventListener("click", async () => {
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(manifestUrl);
      button.textContent = "Copied!";
    } catch {
      window.prompt("Copy the Owlbear Bard install link:", manifestUrl);
    }
    window.setTimeout(() => { button.textContent = original; }, 1800);
  });
}
