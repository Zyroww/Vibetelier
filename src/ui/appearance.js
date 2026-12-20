(() => {
  "use strict";

  const palettes = [
    { id: "astral", name: "Astral" },
    { id: "saphir", name: "Saphir" },
    { id: "braise", name: "Braise" },
    { id: "silex", name: "Silex" },
    { id: "ambre", name: "Ambre" },
    { id: "amethyste", name: "Améthyste" },
    { id: "orchidee", name: "Orchidée" },
    { id: "cristal", name: "Cristal" },
    { id: "lagon", name: "Lagon" },
    { id: "mousse", name: "Mousse" },
    { id: "cuivre", name: "Cuivre" }
  ];
  const storageKey = "vibetelier.theme";
  const picker = document.getElementById("appearance");
  const open = document.getElementById("theme-open");
  const close = document.getElementById("theme-close");
  const options = document.getElementById("theme-options");
  const buttons = new Map();

  function applyTheme(palette) {
    document.documentElement.dataset.theme = palette.id;
    for (const [id, button] of buttons) {
      button.setAttribute("aria-pressed", String(id === palette.id));
    }
    open.title = "Thème actuel : " + palette.name;
    document.dispatchEvent(new CustomEvent("vibetelier:theme"));
  }

  for (const palette of palettes) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-choice";
    button.dataset.palette = palette.id;
    const sample = document.createElement("span");
    sample.className = "theme-sample";
    sample.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "theme-name";
    label.textContent = palette.name;
    button.append(sample, label);
    button.addEventListener("click", () => {
      applyTheme(palette);
      try { localStorage.setItem(storageKey, palette.id); } catch {}
    });
    buttons.set(palette.id, button);
    options.append(button);
  }

  let saved;
  try { saved = localStorage.getItem(storageKey); } catch {}
  applyTheme(palettes.find(palette => palette.id === saved) || palettes.find(palette => palette.id === "cristal"));

  open.addEventListener("click", () => {
    picker.showModal();
    buttons.get(document.documentElement.dataset.theme).focus();
  });
  close.addEventListener("click", () => picker.close());
  picker.addEventListener("close", () => open.focus());
})();
