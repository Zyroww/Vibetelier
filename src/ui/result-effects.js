(() => {
  const preference = document.getElementById("result-effects-enabled");
  const storageKey = "vibetelier.result-effects";
  const formatter = new Intl.NumberFormat("fr-FR", { useGrouping: "always", signDisplay: "exceptZero" });
  const trendPaths = {
    gain: ["M 1 77 L 52 19 L 85 65 L 123 15 L 158 63 L 234 9", "M 204 10 L 234 9 L 226 35"],
    loss: ["M 1 70 L 52 10 L 88 64 L 127 14 L 160 60 L 187 38 L 234 73", "M 205 70 L 234 73 L 228 46"]
  };
  let enabled = true;
  let currentEffect;
  let removalTimer;
  let announcementFrame;
  let audioContext;

  try { enabled = localStorage.getItem(storageKey) !== "off"; } catch {}

  // Sound is deliberately synthesized here so feedback stays instant, local and
  // dependency-free. Every action gets one short, musically related signature.
  function getAudioContext() {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      audioContext ||= new AudioCtor();
      if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
      return audioContext;
    } catch { return null; }
  }

  function tone(ctx, frequency, start, duration, type = "sine", peak = 0.045, endFrequency) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const when = ctx.currentTime + start;
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, when);
    if (endFrequency) oscillator.frequency.exponentialRampToValueAtTime(endFrequency, when + duration);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(peak, when + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(when);
    oscillator.stop(when + duration + 0.02);
  }

  function noise(ctx, start, duration, peak = 0.018) {
    const length = Math.ceil(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    const when = ctx.currentTime + start;
    gain.gain.setValueAtTime(peak, when);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    source.buffer = buffer;
    source.connect(gain).connect(ctx.destination);
    source.start(when);
    source.stop(when + duration + 0.01);
  }

  function playScanSound(success) {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (success) {
      tone(ctx, 659.25, 0, 0.075, "triangle", 0.038);
      tone(ctx, 987.77, 0.055, 0.13, "sine", 0.032);
      noise(ctx, 0.045, 0.055, 0.008);
    } else {
      tone(ctx, 293.66, 0, 0.105, "sine", 0.028, 246.94);
      tone(ctx, 220, 0.075, 0.14, "triangle", 0.022, 196);
    }
  }
  window.playScanSound = playScanSound;

  function playBreakSound(profit) {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (profit > 0) {
      tone(ctx, 392, 0, 0.09, "triangle", 0.025);
      tone(ctx, 587.33, 0.065, 0.14, "triangle", 0.034);
      tone(ctx, 783.99, 0.12, 0.2, "sine", 0.026);
      noise(ctx, 0.08, 0.07, 0.007);
    } else {
      tone(ctx, 196, 0, 0.16, "sine", 0.034, 130.81);
      tone(ctx, 146.83, 0.09, 0.2, "triangle", 0.022, 110);
      noise(ctx, 0.02, 0.12, 0.009);
    }
  }

  const liveRegion = document.createElement("span");
  liveRegion.className = "vibe-result-announcement";
  liveRegion.setAttribute("role", "status");
  liveRegion.setAttribute("aria-live", "polite");
  liveRegion.setAttribute("aria-atomic", "true");
  document.body.append(liveRegion);

  function removeCurrentEffect() {
    clearTimeout(removalTimer);
    currentEffect?.remove();
    currentEffect = undefined;
  }
  document.addEventListener("vibetelier:view", removeCurrentEffect);

  if (preference) {
    preference.checked = enabled;
    preference.addEventListener("change", () => {
      enabled = preference.checked;
      try { localStorage.setItem(storageKey, enabled ? "on" : "off"); } catch {}
      if (!enabled) removeCurrentEffect();
    });
  }

  function part(tag, className, value) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = value;
    return node;
  }

  function trendArrow(tone) {
    const namespace = "http://www.w3.org/2000/svg";
    const graphic = document.createElementNS(namespace, "svg");
    graphic.setAttribute("class", "vibe-result-trend");
    graphic.setAttribute("viewBox", "0 0 240 82");
    graphic.setAttribute("preserveAspectRatio", "none");
    graphic.setAttribute("focusable", "false");
    for (const shape of trendPaths[tone]) {
      const path = document.createElementNS(namespace, "path");
      path.setAttribute("d", shape);
      path.setAttribute("pathLength", "100");
      graphic.append(path);
    }
    return graphic;
  }

  document.addEventListener("vibetelier:result", event => {
    const { profit, name, icon } = event.detail ?? {};
    if (!Number.isSafeInteger(profit)) return;

    removeCurrentEffect();
    const tone = profit > 0 ? "gain" : profit < 0 ? "loss" : "even";
    const label = profit > 0 ? "Bénéfice estimé" : profit < 0 ? "Perte estimée" : "À l’équilibre";
    const amount = formatter.format(profit).replace(/^-/, "−") + " K";
    cancelAnimationFrame(announcementFrame);
    liveRegion.textContent = "";
    announcementFrame = requestAnimationFrame(() => { liveRegion.textContent = label + " · " + amount; });
    if (!enabled) return;
    if (tone !== "even") playBreakSound(profit);

    currentEffect = document.createElement("div");
    currentEffect.className = "vibe-result-effect";
    currentEffect.dataset.tone = tone;
    currentEffect.setAttribute("aria-hidden", "true");

    const card = document.createElement("div");
    card.className = "vibe-result-card";
    if (tone !== "even") card.append(trendArrow(tone));
    const symbol = document.createElement("div");
    symbol.className = "vibe-result-symbol";
    symbol.append(part("span", "vibe-result-direction", profit > 0 ? "↗" : profit < 0 ? "↘" : "="));
    if (icon) {
      const item = new Image();
      item.alt = "";
      item.referrerPolicy = "no-referrer";
      item.addEventListener("load", () => {
        symbol.prepend(item);
        symbol.classList.add("with-img");
      }, {once:true});
      item.src = icon;
    }
    const copy = document.createElement("div");
    copy.className = "vibe-result-copy";
    if (typeof name === "string" && name.trim()) copy.append(part("span", "vibe-result-item", name.trim()));
    copy.append(part("span", "vibe-result-label", label), part("strong", "vibe-result-amount", amount));
    card.append(symbol, copy);
    currentEffect.append(card);
    document.body.append(currentEffect);
    removalTimer = setTimeout(removeCurrentEffect, 2200);
  });
})();
