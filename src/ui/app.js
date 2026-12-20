"use strict";

const $ = id => document.getElementById(id);
const bridge = window.chrome && window.chrome.webview;
const number = new Intl.NumberFormat("fr-FR", {useGrouping:"always"});
const shortDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });
const fullDate = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });
const draftKey = "atelier-brisage.draft.1";
const percent = new Intl.NumberFormat("fr-FR", { style:"percent", maximumFractionDigits:1, signDisplay:"exceptZero" });
let sessions = [];
let selected = null;
let editId = "";
let request = 0;
let timer = 0;
let matches = [];
let active = -1;
let compact = false;
let pending = null;
let valuationOnly = true;
let selectedChartId = "";
let inspectablePoints = [];
let clearingHistory = false;
let ready = false;
let chartFrame = 0;
let ingredients = [];
let itemCount = 1;
let craftDraft = null;
let craftEstimate = null;
let lastPrices = new Map();
let activeServer = "";
let historyAction = "";
let historyActionPending = false;
let historyActionFromDetail = false;
let historyDeleteIds = [];
let selectingHistory = false;
const selectedHistoryIds = new Set();
try { activeServer = localStorage.getItem("vibetelier.server") || ""; } catch {}
const ingredientLimit = 100;
let recipeRequest = 0;
let recipe = null;
let recipePending = false;
let recipeError = "";
let craftTouched = false;
let detailSession = null;
const crusherLogo = $("mark").firstElementChild;

function send(action, values = {}) {
  if (bridge) bridge.postMessage(JSON.stringify({ action, ...values }));
}

function announce(message = "", error = false) {
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
}

function money(value) {
  return (value > 0 ? "+" : "") + number.format(value) + " K";
}

function colorAmount(el, value) {
  el.classList.toggle("negative", value < 0);
  el.classList.toggle("positive", value > 0);
}

function roiText(profit, cost) {
  return profit === null || !cost ? "—" : percent.format(Number(profit) / Number(cost));
}

function numericValue(input) {
  const raw = input.value.replace(/[ \u00a0\u202f]/g, "");
  const amount = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(amount) ? amount : null;
}

function saleIsEstimated() {
  return $("form").elements.sale.value === "estimate";
}

function renderProfit() {
  const cost = numericValue($("cost"));
  const gain = numericValue($("gain"));
  const estimated = saleIsEstimated();
  const received = partialReceived();
  const hasBoth = cost !== null && gain !== null && received !== null && Number.isSafeInteger(gain + received);
  const result = hasBoth ? gain + received - cost : 0;
  const forecast = numericValue($("forecast"));
  const guide = $("entry-guide");
  guide.hidden = cost === null;
  if (!guide.hidden) {
    const gap = cost - (received ?? 0);
    const delta = forecast === null ? null : hasBoth ? gain + received - forecast : forecast - cost;
    const count = numericValue($("entry-count"));
    const perItem = hasBoth && count > 1 && count <= 99999 ? money(Math.round(result / count)) + " / objet" : "";
    const hint = hasBoth ? perItem || (result === 0 ? "Équilibre" : result > 0 ? "Lot rentable" : "Lot en perte")
      : "Équilibre · " + number.format(Math.max(gap, 0)) + " K nets";
    guide.textContent = hint;
    if (delta !== null) {
      const comparison = document.createElement("strong");
      comparison.textContent = (hasBoth ? "Écart " : "Prévu ") + money(delta);
      colorAmount(comparison, delta);
      guide.append(comparison);
    }
  }
  $("forecast-summary").hidden = forecast === null;
  $("forecast-summary").textContent = forecast === null ? "" : number.format(forecast) + " K";
  $("gain-label").textContent = valuationOnly ? "Runes nettes du lot" : estimated ? "Revente estimée des runes" : "Ventes nettes";
  $("partial-sale").hidden = !estimated;
  if (!estimated) $("received").setCustomValidity("");
  $("profit-label").textContent = hasBoth && result < 0 ? (estimated ? "Perte estimée" : "Perte nette") : estimated ? "Résultat estimé" : "Résultat net";
  $("profit").textContent = hasBoth ? money(result) : "— K";
  colorAmount($("profit"), result);
  if (result === 0) delete $("entry-ledger").dataset.tone;
  else $("entry-ledger").dataset.tone = result > 0 ? "gain" : "loss";
  $("entry-roi").textContent = roiText(hasBoth ? result : null, cost);
  colorAmount($("entry-roi"), result);
  if (compact) renderMini();
}

function partialReceived() {
  const input = $("received");
  return saleIsEstimated() && input.value.trim() ? numericValue(input) : 0;
}

function renderEntryCount() {
  const field = $("entry-count");
  field.value = itemCount;
  field.readOnly = ingredients.length > 0;
  field.setCustomValidity("");
}

function receivedBy(session) {
  return session.estimated ? session.received ?? 0 : session.gain;
}

function renderCostMode() {
  const count = ingredients.length;
  $("cost").readOnly = count > 0;
  $("manual-cost").hidden = !count;
  renderEntryCount();
  $("open-craft").textContent = count
    ? `Ingrédients · ${itemCount} item${itemCount === 1 ? "" : "s"}` : recipe?.length
      ? `Renseigner les prix (${recipe.length})` : "Calculer avec les ingrédients";
}

function resetRecipe() {
  recipeRequest += 1;
  recipe = null;
  recipePending = false;
  recipeError = "";
  renderCostMode();
}

function requestRecipe() {
  if (!selected?.itemId || recipePending || recipe !== null) return;
  recipePending = true;
  recipeError = "";
  send("recipe", { itemId: selected.itemId, request: ++recipeRequest });
}

function renderRecipeStatus() {
  const status = recipePending ? "Chargement de la recette…"
    : recipeError ? "Recette indisponible. Tu peux ajouter les ingrédients à la main."
    : recipe?.length ? ""
    : recipe ? "Aucune recette disponible pour cet item." : "";
  $("recipe-status").textContent = status;
  $("recipe-status").hidden = !status;
}

function populateCraft(lines) {
  $("ingredients").replaceChildren();
  for (const ingredient of lines.length ? lines : [{}]) addIngredient(ingredient);
  calculateCraft();
}

function recipeWithPrices() {
  return (recipe || []).map(ingredient => {
    const previous = scanPrice(ingredient.name, $("craft-server").value, ingredient.packSize);
    return previous ? {...ingredient, unitPrice: previous.price, packSize:previous.packSize, priceDate: previous.date} : ingredient;
  });
}

function priceKey(name, server) {
  return JSON.stringify([simplifyName(name),simplifyName(server || "")]);
}

function updatePriceHint(row, date) {
  const field = row.querySelector('[data-field="unitPrice"]');
  row.dataset.priceDate = date || "";
  const [name,,,pack]=row.querySelectorAll("input");
  const check=date&&window.scanHistory?.some(r=>r.date===Number(date)&&r.verified===false&&r.pack===Number(pack.value)&&r.value===numericValue(field)&&simplifyName(r.name)===simplifyName(name.value));
  row.toggleAttribute("data-check",Boolean(check));
  if (date) field.title = "Prix saisi le " + fullDate.format(new Date(Number(date)));
  else field.removeAttribute("title");
}

function rememberCraft() {
  craftDraft = {
    count: $("craft-count").value,
    server: $("craft-server").value,
    lines: ingredientRows().map(row => {
      const [name,quantity,unitPrice,packSize] = row.querySelectorAll("input");
      return { name:name.value, quantity:quantity.value, unitPrice:unitPrice.value,
        packSize:packSize.value, icon:row.dataset.icon, priceDate:row.dataset.priceDate || "" };
    })
  };
  storeDraft();
}

function receiveRecipe(message) {
  if (message.request !== recipeRequest || message.itemId !== selected?.itemId) return;
  recipePending = false;
  recipeError = message.error || "";
  recipe = message.error ? null : message.items;
  renderCostMode();
  if (!$("craft").open) return;
  renderRecipeStatus();
  if (!craftTouched && !ingredients.length && recipe?.length) {
    populateCraft(recipeWithPrices());
    focusCraftInput();
  }
}

function ingredientRows() {
  return Array.from($("ingredients").children);
}

function addIngredient(ingredient = {}, focus = false) {
  const row = $("ingredient-template").content.firstElementChild.cloneNode(true);
  const fields = row.querySelectorAll("input");
  fields[0].value = ingredient.name ?? "";
  fields[1].value = ingredient.quantity ?? 1;
  fields[2].value = ingredient.unitPrice ?? "";
  fields[3].value = ingredient.packSize ?? 1;
  syncPackPreset(row);
  const preset = row.querySelector('[data-field="packPreset"]');
  preset.addEventListener("change", () => {
    const custom = preset.value === "custom";
    fields[3].hidden = !custom;
    fields[3].value = custom ? "" : preset.value;
    if (custom) fields[3].focus();
    fields[3].dispatchEvent(new Event("input", {bubbles:true}));
  });
  updatePriceHint(row, ingredient.priceDate ?? ingredient.pricedAt);
  for (const field of [fields[2], fields[3]]) field.addEventListener("input", () => updatePriceHint(row));
  row.dataset.icon = safeIcon(ingredient.icon);
  const thumb = row.querySelector(".ingredient-icon");
  thumb.hidden = !row.dataset.icon;
  setPicture(thumb, ingredient.displayIcon || row.dataset.icon, "◇");
  if (row.dataset.icon) {
    const caption = row.querySelector(".ingredient-caption");
    caption.textContent = fields[0].value;caption.title=fields[0].value;
    caption.hidden = false;
    fields[0].hidden = true;
    fields[1].setAttribute("aria-label", "Quantité de " + fields[0].value);
    fields[2].setAttribute("aria-label", "Prix du lot de " + fields[0].value);
    fields[3].setAttribute("aria-label", "Quantité par lot de " + fields[0].value);
    preset.setAttribute("aria-label", "Taille du lot de " + fields[0].value);
  }
  fields[0].title = fields[0].value;
  fields[0].addEventListener("input", () => {
    fields[0].title = fields[0].value;
    row.dataset.icon = "";
    thumb.hidden = true;
  });
  row.querySelector("button").addEventListener("click", () => {
    craftTouched = true;
    const nextFocus = (row.nextElementSibling || row.previousElementSibling)?.querySelector("input:not([hidden])");
    row.remove();
    if (!ingredientRows().length) addIngredient({}, true);
    else nextFocus.focus();
    calculateCraft();
    rememberCraft();
  });
  $("ingredients").append(row);
  if (focus) fields[0].focus();
}

function syncPackPreset(row) {
  const size = row.querySelector('[data-field="packSize"]');
  const preset = row.querySelector('[data-field="packPreset"]');
  preset.value = ["1","10","100","1000"].includes(size.value) ? size.value : "custom";
  size.hidden = preset.value !== "custom";
}

function ingredientCost(lines,count){
  const sum=lines.reduce((acc,line)=>{
    const pack=BigInt(line.packSize||1);
    return acc+(BigInt(line.quantity)*BigInt(line.unitPrice)*BigInt(count)+pack-1n)/pack;
  },0n);
  return sum<=BigInt(Number.MAX_SAFE_INTEGER)?Number(sum):null;
}

function calculateCraft() {
  const lines = [];
  let total = 0n;
  let error = "";
  let firstInvalid;
  const rows = ingredientRows();
  const count = numericValue($("craft-count"));
  if (count === null || count < 1 || count > 99999) {
    error = "Indique un nombre d’items de 1 à 99 999.";
    firstInvalid = $("craft-count");
  }
  for (const [index, row] of rows.entries()) {
    const [nameField, quantityField, priceField, packField] = row.querySelectorAll("input");
    const subtotal = row.querySelector("output");
    const name = nameField.value.trim();
    const quantity = numericValue(quantityField);
    const unitPrice = numericValue(priceField);
    const packSize = numericValue(packField);
    const empty = !name && !priceField.value.trim() && quantity === 1;
    const invalid = empty ? null : !name ? nameField : !quantity ? quantityField : unitPrice === null ? priceField : !packSize ? packField : null;
    for (const field of [nameField, quantityField, priceField, packField]) {
      field.setAttribute("aria-invalid", String(field === invalid));
    }
    const lineCost = empty || invalid || !count ? null
      : (BigInt(quantity) * BigInt(unitPrice) * BigInt(count) + BigInt(packSize - 1)) / BigInt(packSize);
    subtotal.textContent = lineCost === null ? "—" : number.format(lineCost);
    if (empty) continue;
    if (invalid) {
      firstInvalid ??= invalid;
      const issue = invalid === nameField ? "nom manquant" : invalid === quantityField ? "quantité entière ≥ 1"
        : invalid === packField ? "taille du lot entière ≥ 1" : "prix entier en K (0 si gratuit)";
      error ||= `Ligne ${index + 1} · ${issue}.`;
      continue;
    }
    total += lineCost ?? 0n;
    lines.push({ name, quantity, unitPrice, packSize, icon: row.dataset.icon });
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) error = "Le total dépasse le montant pris en charge.";
  $("craft-total").textContent = error || !lines.length ? "— K" : number.format(total) + " K";
  $("add-ingredient").disabled = rows.length >= ingredientLimit;
  const missing=rows.filter(row=>row.querySelector('[data-field="name"]').value.trim()&&!row.querySelector('[data-field="unitPrice"]').value.trim()).length;
  const reused = rows.filter(row => row.dataset.priceDate).length;
  const prices = [];
  if (missing) prices.push(missing + " prix manquant" + (missing > 1 ? "s" : ""));
  if (reused) prices.push(reused + " prix repris à vérifier");
  $("price-status").hidden = !prices.length;
  $("price-status").textContent = prices.join(" · ");
  $("craft-error").hidden = true;
  $("simulate").hidden = rows.length < 3 || $("craft-profit-panel").open;
  $("craft-profit-results").classList.toggle("has-reference",!!$("craft-reference-value").value);
  renderCraftProfit(error || !lines.length ? null : Number(total), count);
  return { lines, total:Number(total), count, error, firstInvalid };
}

const craftEstimateFields = ["craft-target", "craft-reference-coef", "craft-reference-value", "craft-reference-count"];

function craftReferences() {
  const itemName = simplifyName($("item").value);
  const server = simplifyName($("craft-server").value);
  return sessions.filter(session => (session.valuationOnly || !session.estimated) && session.coefficient
    && (selected?.itemId ? selected.itemId === session.itemId : itemName && itemName === simplifyName(session.name))
    && (!server || server === simplifyName(session.server || "")));
}

function refreshCraftReferences(selectedId = $("craft-reference-session").value) {
  const menu = $("craft-reference-session");
  const candidates = craftReferences();
  const reference = candidates.find(session => session.id === selectedId);
  menu.replaceChildren(new Option("Saisie manuelle",""), ...candidates.map(session => new Option(
    `${fullDate.format(new Date(session.date))} · ${number.format(session.coefficient)} % · ${session.server || "Sans serveur"}`, session.id)));
  menu.value = reference?.id || "";
  $("craft-reference-wrap").hidden = !candidates.length;
  $("craft-reference-note").hidden = !reference;
  if (reference) $("craft-reference-note").textContent = "Lot de référence · " + number.format(reference.gain)
    + " K nets pour " + (reference.itemCount || 1) + " objet" + (reference.itemCount > 1 ? "s" : "");
}

function rememberCraftEstimate() {
  craftEstimate = {
    values: craftEstimateFields.map(id => $(id).value),
    referenceId: $("craft-reference-session").value,
    open: $("craft-profit-panel").open
  };
  storeDraft();
}

function craftSimulation(cost,count) {
  const [target,reference,value,referenceCount] = craftEstimateFields.map(readSimulationInput);
  return simulationResult([cost,value,reference,target,count,referenceCount]);
}

function renderCraftProfit(cost, count) {
  const {ready,threshold,profit,projected} = craftSimulation(cost,count);
  $("craft-estimated-profit").textContent = profit === null ? "—" : money(profit);
  colorAmount($("craft-estimated-profit"),profit);
  colorAmount($("craft-estimated-profit").parentElement,profit);
  $("craft-break-even").textContent = formatThreshold(ready,threshold,cost);
  const invalidCoefficient = ["craft-target","craft-reference-coef"].some(id => $(id).value.trim() && coefficientValue($(id)) === null);
  $("reference-help").hidden = projected !== null;
  $("craft-profit-status").textContent = invalidCoefficient ? "Indique un coefficient de 1 à 4 000 %."
    : cost === null ? "Renseigne tous les prix du craft pour calculer la rentabilité."
    : !ready ? "Indique la revente nette, le coefficient et la quantité du brisage de référence."
    : projected === null ? "Saisis le coefficient à tester pour prévoir la valeur du lot."
    : projected > BigInt(Number.MAX_SAFE_INTEGER) ? "Prévision trop élevée pour être reportée."
    : "Runes prévues · " + number.format(projected) + " K nets";
  const apply = $("craft-form").querySelector(".primary");
  apply.textContent = projected !== null && projected <= BigInt(Number.MAX_SAFE_INTEGER)
    ? "Appliquer coût et prévision" : "Appliquer le coût";
}

$("craft-reference-session").addEventListener("change", event => {
  const reference = craftReferences().find(session => session.id === event.target.value);
  if (reference) {
    $("craft-reference-coef").value = number.format(reference.coefficient);
    $("craft-reference-value").value = number.format(reference.gain);
    $("craft-reference-count").value = reference.itemCount ?? 1;
    if (!$("craft-target").value) $("craft-target").value = number.format(reference.coefficient);
  }
  refreshCraftReferences();
  calculateCraft();
  rememberCraftEstimate();
});

for (const id of craftEstimateFields) {
  $(id).addEventListener("input", () => {
    if (id !== "craft-target") {
      $("craft-reference-session").value = "";
      $("craft-reference-note").hidden = true;
    }
    calculateCraft();
    rememberCraftEstimate();
  });
}
$("simulate").addEventListener("click", () => {
  $("craft-profit-panel").open = true;
  $("craft-target").focus();
});
$("craft-profit-panel").addEventListener("toggle", () => {
  if (!$("craft").open) return;
  calculateCraft();
  rememberCraftEstimate();
  if ($("craft-profit-panel").open) $("craft-profit-panel").scrollIntoView({block:"start"});
});


$("open-craft").addEventListener("click", () => {
  closeMatches();
  $("craft-item").textContent = $("item").value.trim();
  setPicture($("craft-item-icon"),selected?.icon,"◇");
  craftTouched = Boolean(craftDraft);
  $("craft-count").value = craftDraft?.count ?? itemCount;
  $("craft-server").value = craftDraft?.server ?? activeServer;
  $("craft-profit-panel").open = craftEstimate?.open ?? false;
  craftEstimateFields.forEach((id,index) => {
    $(id).value = craftEstimate?.values[index] ?? (index === 0 ? $("coefficient").value : index === 3 ? "1" : "");
  });
  refreshCraftReferences(craftEstimate?.referenceId || "");
  if (!ingredients.length) requestRecipe();
  populateCraft(craftDraft?.lines ?? (ingredients.length ? ingredients : recipeWithPrices()));
  renderRecipeStatus();
  $("craft-error").hidden = true;
  $("craft").showModal();
  focusCraftInput();
});

function focusCraftInput() {
  const first = $("ingredients").querySelector("input:not([hidden])");
  const missing = $("ingredients").querySelector('[data-field="unitPrice"]:placeholder-shown');
  const field = first.dataset.field === "name" ? first : missing || $("ingredients").querySelector('[data-field="unitPrice"]');
  const body = $("craft").querySelector(".craft-body");
  body.scrollTop = 0;
  field.focus({preventScroll:true});
  if (field.getBoundingClientRect().bottom > body.getBoundingClientRect().bottom) field.scrollIntoView({block:"nearest"});
}
$("cancel-craft").addEventListener("click", () => $("craft").close());
$("ingredients").addEventListener("keydown", event => {
  if (event.ctrlKey || event.isComposing || event.key !== "Enter" || event.target.dataset.field !== "unitPrice") return;
  const row = event.target.closest(".ingredient-row");
  const next = (event.shiftKey ? row.previousElementSibling : row.nextElementSibling)?.querySelector('[data-field="unitPrice"]');
  if (event.shiftKey) event.preventDefault();
  if (next) {
    event.preventDefault();
    next.focus();
    next.select();
  }
});
$("add-ingredient").addEventListener("click", () => {
  craftTouched = true;
  addIngredient({}, true);
  calculateCraft();
  rememberCraft();
});
$("ingredients").addEventListener("input", event => {
  if (event.target.dataset.field === "packPreset") return;
  craftTouched = true;
  calculateCraft();
  $("craft-error").hidden = true;
  rememberCraft();
});
$("craft-count").addEventListener("input", () => {
  calculateCraft();
  $("craft-error").hidden = true;
  if (recipePending && !craftTouched) return;
  rememberCraft();
});
$("craft-server").addEventListener("change", () => {
  const oldReference = $("craft-reference-session").value;
  refreshCraftReferences();
  if (oldReference && !$("craft-reference-session").value) {
    for (const id of ["craft-reference-coef","craft-reference-value"]) $(id).value = "";
    $("craft-reference-count").value = "1";
    rememberCraftEstimate();
  }
  for (const row of ingredientRows()) {
    const [name,,price,pack] = row.querySelectorAll("input");
    if (price.value.trim() && !row.dataset.priceDate) continue;
    const previous = scanPrice(name.value,$("craft-server").value,pack.value);
    price.value = previous?.price ?? "";
    pack.value = previous?.packSize ?? 1;
    syncPackPreset(row);
    updatePriceHint(row,previous?.date);
  }
  calculateCraft();
  if (!recipePending || craftTouched) rememberCraft();
});
$("manual-cost").addEventListener("click", () => {
  ingredients = [];
  craftDraft = null;
  renderCostMode();
  storeDraft();
  $("cost").focus();
});
$("craft-form").addEventListener("submit", event => {
  event.preventDefault();
  const { lines, total, count, error, firstInvalid } = calculateCraft();
  if (error || !lines.length) {
    $("craft-error").textContent = error || "Ajoute au moins un ingrédient.";
    $("craft-error").hidden = false;
    (firstInvalid || $("ingredients").querySelector("input")).focus();
    return;
  }
  ingredients = lines;
  itemCount = count;
  activeServer = $("craft-server").value.trim();
  try { localStorage.setItem("vibetelier.server", activeServer); } catch {}
  craftDraft = null;
  $("cost").value = number.format(total);
  const forecast = craftSimulation(total,count).projected;
  if (forecast !== null && forecast <= BigInt(Number.MAX_SAFE_INTEGER)) {
    $("forecast").value = number.format(forecast);
    $("forecast").dataset.source = "craft";
  } else if ($("forecast").dataset.source === "craft") {
    $("forecast").value = "";
    delete $("forecast").dataset.source;
  }
  $("cost").setCustomValidity("");
  renderCostMode();
  renderProfit();
  storeDraft();
  $("craft").close();
  $("gain").focus();
});

function safeIcon(url) {
  return typeof url === "string" && (/^https:\/\//i.test(url) || /^data:image\/(png|jpeg|webp|gif);base64,/i.test(url)) ? url : "";
}

function setPicture(container, url, fallback = "") {
  container.textContent = fallback;
  const src = safeIcon(url);
  container.classList.toggle("with-img", !!src);
  if (container === $("selected-icon")) container.classList.toggle("search-symbol", !src);
  if (!src) {
    if (container === $("mark")) container.replaceChildren(crusherLogo);
    return;
  }
  const image = new Image();
  image.alt = "";
  image.referrerPolicy = "no-referrer";
  image.onerror = () => {
    if (image.parentNode === container) setPicture(container, "", fallback);
  };
  image.src = src;
  container.replaceChildren(image);
}

function renderItemField() {
  window.refreshScanMean?.();
  $("item-preview").textContent = $("item").value.trim();
  setPicture($("selected-icon"), selected?.icon);
}

function draft() {
  return { id: editId, name: $("item").value, selected, cost: $("cost").value,
    gain: $("gain").value, estimated: saleIsEstimated(), ingredients, coefficient: $("coefficient").value,
    received:$("received").value, itemCount, craftDraft, craftEstimate, server:activeServer,
    forecast:$("forecast").value, forecastSource:$("forecast").dataset.source, valuationOnly };
}

function storeDraft() {
  try { localStorage.setItem(draftKey, JSON.stringify(draft())); } catch { /* Storage can be disabled by the host. */ }
}

function readDraft() {
  try { return JSON.parse(localStorage.getItem(draftKey)); } catch { return null; }
}

function closeMatches() {
  clearTimeout(timer);
  request++;
  matches = [];
  active = -1;
  $("suggest").hidden = true;
  $("matches").replaceChildren();
  $("matches").removeAttribute("aria-busy");
  $("suggest").classList.remove("loading");
  $("item").setAttribute("aria-expanded", "false");
  $("item").removeAttribute("aria-activedescendant");
}

function choose(index) {
  const item = matches[index];
  if (!item) return;
  selected = { itemId: item.itemId, name: item.name, icon: safeIcon(item.icon) };
  $("item").value = selected.name;
  renderItemField();
  closeMatches();
  resetRecipe();
  requestRecipe();
  storeDraft();
  $("open-craft").focus();
}

function showMatches(message) {
  if (message.request !== request || document.activeElement !== $("item")) return;
  matches = (message.items || []).filter(i => typeof i.name === "string" && i.name.trim());
  active = -1;
  $("matches").removeAttribute("aria-busy");
  $("suggest").classList.remove("loading");
  const options = matches.map((item, index) => {
    const option = document.createElement("li");
    option.id = "match-" + index;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    const thumbnail = document.createElement("span");
    thumbnail.className = "thumbnail";
    thumbnail.setAttribute("aria-hidden", "true");
    setPicture(thumbnail, item.icon, "◇");
    option.append(thumbnail, document.createTextNode(item.name));
    option.addEventListener("pointerdown", event => event.preventDefault());
    option.addEventListener("click", () => choose(index));
    return option;
  });
  $("matches").replaceChildren(...options);
  $("search-msg").textContent = message.error
    ? "Catalogue indisponible. Tu peux garder ce nom et saisir la recette à la main."
    : "Aucun item trouvé. Tu peux garder ce nom.";
  $("search-msg").hidden = matches.length > 0;
  $("suggest").hidden = false;
  $("item").setAttribute("aria-expanded", "true");
}

function search() {
  closeMatches();
  if (selected) {
    $("forecast").value = "";
    delete $("forecast").dataset.source;
  }
  craftEstimate = null;
  if (selected && $("item").value.trim() !== selected.name && ingredients.length) {
    ingredients = [];
    $("cost").value = "";
  }
  if (selected) {
    craftDraft = null;
    itemCount = 1;
  }
  selected = null;
  resetRecipe();
  renderItemField();
  const query = $("item").value.trim();
  if (query.length >= 2) {
    const ticket = request;
    timer = setTimeout(() => {
      $("suggest").hidden = false;
      $("suggest").classList.add("loading");
      $("matches").setAttribute("aria-busy", "true");
      $("search-msg").hidden = false;
      $("search-msg").textContent = "Recherche des items…";
      send("search", { query, request: ticket });
    }, 170);
  }
}

function switchPage(page) {
  closeMatches();
  if (!$("settings").hidden) $("settings-btn").click();
  $("receipt").hidden = true;
  const current = page === true ? "history" : page === false ? "entry" : page;
  if ($(current).hidden) document.dispatchEvent(new Event("vibetelier:view"));
  for (const id of ["entry", "history"]) {
    $(id).hidden = current !== id;
    if (current === id) $("tab-" + id).setAttribute("aria-current", "page");
    else $("tab-" + id).removeAttribute("aria-current");
  }
  $("content").scrollTo(0, 0);
  announce();
  if (current === "history") renderHistory();
}

function fillForm(data = {}) {
  closeMatches();
  editId = data.id || "";
  valuationOnly = data.valuationOnly ?? (!editId && !data.received && !(data.gain && data.estimated === false));
  selected = data.selected || (data.itemId ? { itemId: data.itemId, name: data.name, icon: data.icon } : null);
  $("item").value = data.name || "";
  $("cost").value = data.cost ?? "";
  ingredients = data.ingredients ?? [];
  itemCount = data.itemCount ?? 1;
  craftDraft = data.craftDraft ?? null;
  craftEstimate = data.craftEstimate ?? null;
  if (data.server !== undefined) activeServer = data.server;
  else {
    try { activeServer = localStorage.getItem("vibetelier.server") || ""; } catch { activeServer = ""; }
  }
  resetRecipe();
  $("gain").value = data.gain ?? "";
  $("forecast").value = data.forecast ?? "";
  $("forecast").dataset.source = data.forecastSource || "";
  $("forecast-details").open = false;
  $("sale-details").hidden = valuationOnly;
  $("sale-details").open = false;
  $("received").value = data.received || "";
  $("coefficient").value = typeof data.coefficient==="number" ? number.format(data.coefficient) : data.coefficient || "";
  $("form").elements.sale.value = valuationOnly || data.estimated ? "estimate" : "paid";
  $("form-title").textContent = editId ? "Modifier le brisage" : "Nouveau brisage";
  $("save").textContent = editId ? "Enregistrer les modifications" : "Noter le brisage";
  $("cancel").hidden = !editId;
  renderItemField();
  renderEntryCount();
  for (const id of ["item", "cost", "gain", "coefficient", "received", "forecast"]) $(id).setCustomValidity("");
  renderProfit();
}

function renderMini() {
  const session = sessions[0];
  const editing = $("item").value.trim() !== "";
  const cost = editing ? numericValue($("cost")) : session && session.cost;
  const gain = editing ? numericValue($("gain")) : session && session.gain;
  const estimated = editing ? saleIsEstimated() : session && session.estimated;
  const received = editing ? partialReceived() : session?.received ?? 0;
  const value = Number.isSafeInteger(cost) && Number.isSafeInteger(gain) && received !== null && Number.isSafeInteger(gain + received) ? gain + received - cost : null;
  $("mini-item").textContent = editing ? $("item").value.trim() : (session ? session.name : "Le Vibetelier");
  $("mini-value").textContent = value !== null ? (estimated ? "≈ " : "") + money(value) : "";
  $("mini-value").title = estimated ? "Résultat estimé" : "Résultat net";
  const action = editId || editing || $("cost").value || $("gain").value ? "Ouvrir la saisie" : "Nouveau brisage";
  $("mini-add").title = action;
  $("mini-add").setAttribute("aria-label", action);
  colorAmount($("mini-value"), value || 0);
  setPicture($("mark"), editing ? selected && selected.icon : session && session.icon);
}

function toggleCompact() {
  compact = !compact;
  closeMatches();
  document.body.classList.toggle("compact", compact);
  $("brand").hidden = compact;
  $("mini").hidden = !compact;
  $("mini-add").hidden = !compact;
  $("fold").setAttribute("aria-expanded", String(!compact));
  const label = compact ? "Déplier la fenêtre" : "Replier la fenêtre";
  $("fold").setAttribute("aria-label", label);
  $("fold").title = label;
  if (compact) renderMini();
  else setPicture($("mark"), "");
  send("compact", { value: compact });
}

function edit(session) {
  if (pending) return;
  switchPage(false);
  if (!editId) {
    try { localStorage.setItem(draftKey + ".new", JSON.stringify(draft())); } catch {}
  }
  fillForm(session);
  storeDraft();
  $("gain").focus();
}

function resetForm() {
  let saved = null;
  if (editId) {
    try {
      saved = JSON.parse(localStorage.getItem(draftKey + ".new"));
      localStorage.removeItem(draftKey + ".new");
    } catch {}
  }
  fillForm(saved || {});
  storeDraft();
}

function queueChart() {
  cancelAnimationFrame(chartFrame);
  chartFrame = requestAnimationFrame(drawChart);
}

function simplifyName(value) {
  return value.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr");
}

function periodSessions() {
  const days = Number($("period").value);
  if (!days) return sessions;
  const start = new Date();
  start.setHours(0,0,0,0);
  start.setDate(start.getDate() - days + 1);
  return sessions.filter(s => s.date >= start.getTime());
}

function visibleSessions() {
  const filter = simplifyName($("filter").value);
  const status = $("history-status").value;
  const cash = $("chart-mode").value === "cash";
  return periodSessions().filter(s => (!filter || simplifyName(s.name).includes(filter))
    && ((!status && !cash) || !s.valuationOnly)
    && (!status || s.estimated === (status === "estimate")));
}

function sessionBalance(session) {
  return sessionRuneValue(session) - session.cost;
}

function sessionRuneValue(session) {
  return session.gain + (session.estimated ? session.received ?? 0 : 0);
}

function rankSessions(rows) {
  const sort = $("history-sort").value;
  if (sort === "recent") return rows;
  return rows.slice().sort((a,b) => sort === "profit"
    ? sessionBalance(b) - sessionBalance(a)
    : (b.cost ? sessionBalance(b) / b.cost : -Infinity) - (a.cost ? sessionBalance(a) / a.cost : -Infinity));
}

function showSession(session) {
  detailSession = session;
  const balance = sessionBalance(session);
  $("detail-title").textContent = (session.itemCount > 1 ? session.itemCount + " × " : "") + session.name;
  $("detail-meta").textContent = fullDate.format(new Date(session.date))
    + (session.server ? " · " + session.server : "")
    + (!session.valuationOnly && !session.estimated ? " · Encaissé" : "")
    + (session.coefficient ? " · " + number.format(session.coefficient) + " %" : "");
  setPicture($("detail-icon"), session.icon, "◇");
  for (const [id, value] of [["detail-cost",session.cost],["detail-received",receivedBy(session)],["detail-stock",sessionRuneValue(session)]]) {
    $(id).textContent = number.format(value) + " K";
  }
  $("detail-result-label").textContent = session.estimated ? "Résultat estimé" : "Résultat net";
  $("detail-balance").textContent = money(balance);
  $("detail-roi").textContent = roiText(balance, session.cost);
  colorAmount($("detail-balance"), balance);
  colorAmount($("detail-roi"), balance);
  $("detail-forecast-row").hidden = session.forecast == null;
  if (session.forecast != null) {
    const variance = sessionRuneValue(session) - session.forecast;
    $("detail-forecast").textContent = number.format(session.forecast) + " K";
    $("detail-variance").textContent = money(variance);
    colorAmount($("detail-variance"),variance);
  }
  $("detail-repeat").textContent = session.ingredients?.length ? "Refaire le craft" : "Nouveau lot";
  $("detail-add-sale").hidden = !session.estimated || session.valuationOnly;
  $("detail-legacy").hidden = session.valuationOnly;
  $("detail-legacy").open = false;
  $("detail-sales").replaceChildren(...(session.sales ?? []).slice().sort((a,b) => b.date-a.date).map(sale => {
    const row = document.createElement("li");
    row.textContent = shortDate.format(new Date(sale.date)) + " · " + number.format(sale.amount) + " K encaissés";
    return row;
  }));
  $("detail-sales").hidden = !$("detail-sales").childElementCount;
  $("session-details").showModal();
  $("detail-edit").focus();
}

$("detail-close").addEventListener("click", () => $("session-details").close());
$("detail-edit").addEventListener("click", () => {
  $("session-details").close();
  edit(detailSession);
});
$("detail-repeat").addEventListener("click", () => {
  if (pending) return;
  $("session-details").close();
  if (!detailSession.ingredients?.length) return repeatSession(detailSession);
  repeatSession(detailSession, "open-craft");
  $("open-craft").click();
  const menu = $("craft-reference-session");
  if (craftReferences().includes(detailSession)) {
    menu.value = detailSession.id;
    menu.dispatchEvent(new Event("change"));
    $("craft-profit-panel").open = true;
    $("craft-target").select();
  }
});
function repeatSession(session, focus = "gain") {
  if (pending) return;
  const {itemId,name,icon,cost,ingredients,itemCount,server} = session;
  const fresh=(ingredients||[]).map(line=>{
    const v=scanPrice(line.name,server,line.packSize||1);
    if(!v?.type||v.date<=session.date||v.packSize!==(line.packSize||1))return line;
    return {...line,unitPrice:v.price,priceDate:v.date};
  });
  const total=fresh.length?ingredientCost(fresh,itemCount||1):null;
  fillForm({itemId,name,icon,cost:total??cost,ingredients:total===null?ingredients:fresh,itemCount,server,valuationOnly:true});
  switchPage("entry");
  storeDraft();
  $(focus).focus();
}
$("detail-delete").addEventListener("click", () => openHistoryAction("delete-sessions"));
$("detail-add-sale").addEventListener("click", () => openHistoryAction("add-sale"));
$("history-select").addEventListener("click", () => {
  selectingHistory = !selectingHistory;
  selectedHistoryIds.clear();
  renderHistory();
});
$("history-selection-end").addEventListener("click", () => {
  $("history-select").click();
  ($("history-select").hidden ? $("tab-history") : $("history-select")).focus();
});
$("history-delete-selected").addEventListener("click", () => {
  if (selectedHistoryIds.size) openHistoryAction("delete-sessions", [...selectedHistoryIds]);
});
$("history-action-cancel").addEventListener("click", () => {
  $("history-action").close();
  if (historyActionFromDetail) showSession(detailSession);
  else $("history-delete-selected").focus();
});
$("history-action").addEventListener("cancel", event => {
  event.preventDefault();
  if (!historyActionPending) $("history-action-cancel").click();
});
$("history-action-form").addEventListener("submit", event => {
  event.preventDefault();
  if (historyActionPending) return;
  const data = historyAction === "delete-sessions" ? {ids:historyDeleteIds} : {id:detailSession.id};
  if (historyAction === "add-sale") {
    const amount = numericValue($("sale-amount"));
    const remaining = numericValue($("sale-remaining"));
    const date = Date.parse($("sale-date").value + "T12:00:00");
    if (!amount || remaining === null || !Number.isSafeInteger(date) || $("sale-date").value > $("sale-date").max) {
      showActionError("Indique une date, un montant positif et la revente restante (0 si tout est vendu).");
      return;
    }
    Object.assign(data,{amount,remaining,date});
  }
  setHistoryActionPending(true);
  send(historyAction,data);
});
$("sale-amount").addEventListener("input", () => {
  if ($("sale-remaining").dataset.manual !== "true") {
    $("sale-remaining").value = Math.max(0,detailSession.gain - (numericValue($("sale-amount")) || 0));
  }
});
$("sale-remaining").addEventListener("input", () => { $("sale-remaining").dataset.manual = "true"; });

function setHistoryActionPending(value) {
  historyActionPending = value;
  for (const id of ["history-action-cancel","history-action-confirm"]) $(id).disabled = value;
}

function showActionError(message) {
  setHistoryActionPending(false);
  $("history-action-error").textContent = message;
  $("history-action-error").hidden = false;
}

function openHistoryAction(action, ids = null) {
  if (historyActionPending || pending) return;
  historyAction = action;
  historyActionFromDetail = ids === null;
  const deleting = action === "delete-sessions";
  historyDeleteIds = deleting ? (ids ?? [detailSession.id]) : [];
  if (historyActionFromDetail) $("session-details").close();
  if (deleting) {
    const count = historyDeleteIds.length;
    const single = count === 1;
    const name = single ? sessions.find(session => session.id === historyDeleteIds[0])?.name : "";
    $("history-action-title").textContent = single ? "Supprimer ce brisage ?" : `Supprimer ${number.format(count)} brisages ?`;
    $("history-action-description").textContent = single
      ? `« ${name} » sera retiré de l’historique. Cette action est définitive.`
      : "Les brisages cochés seront retirés de l’historique. Cette action est définitive.";
  } else {
    $("history-action-title").textContent = "Ajouter une vente";
    $("history-action-description").textContent = detailSession.name;
    const today = new Date();
    const date = [today.getFullYear(),today.getMonth()+1,today.getDate()].map(v => String(v).padStart(2,"0")).join("-");
    $("sale-date").max = date;
    $("sale-date").value = date;
    $("sale-amount").value = "";
    $("sale-remaining").value = detailSession.gain;
    $("sale-remaining").dataset.manual = "false";
  }
  $("sale-fields").hidden = deleting;
  $("history-action-confirm").textContent = deleting ? "Supprimer" : "Ajouter";
  $("history-action-confirm").classList.toggle("danger-fill", deleting);
  $("history-action-error").hidden = true;
  $("history-action").showModal();
  $(deleting ? "history-action-cancel" : "sale-amount").focus();
}

function updateHistorySelection() {
  const count = selectedHistoryIds.size;
  $("history-select").setAttribute("aria-pressed", String(selectingHistory));
  $("history-selection").hidden = !selectingHistory;
  $("history-selection-count").textContent = count
    ? `${number.format(count)} ${count === 1 ? "coché" : "cochés"}`
    : "Coche les brisages à supprimer";
  $("history-delete-selected").textContent = count ? `Supprimer (${number.format(count)})` : "Supprimer";
  $("history-delete-selected").disabled = count === 0;
}

function chartPoints(rows) {
  if ($("chart-mode").value !== "cash") return rows.slice().reverse().map(session => ({
    date:session.date, spent:BigInt(session.cost), received:BigInt(sessionRuneValue(session)), session
  }));
  const days = Number($("chart-period").value);
  const cutoff = new Date();
  cutoff.setHours(0,0,0,0);
  if (days) cutoff.setDate(cutoff.getDate()-days+1);
  const points = new Map();
  function add(date, spent, received) {
    if (days && date < cutoff.getTime()) return;
    const day = new Date(date);
    day.setHours(0,0,0,0);
    const key = day.getTime();
    const prior = points.get(key) || {date:key,spent:0n,received:0n};
    prior.spent += BigInt(spent);
    prior.received += BigInt(received);
    points.set(key,prior);
  }
  for (const session of rows) {
    const dated = (session.sales ?? []).reduce((sum,sale) => {
      add(sale.date,0,sale.amount);
      return sum+sale.amount;
    },0);
    add(session.date,session.cost,receivedBy(session)-dated);
  }
  return [...points.values()].sort((a,b) => a.date-b.date);
}

function drawChart() {
  if ($("history").hidden || $("chart-wrap").hidden || compact) return;
  const rows = chartPoints(visibleSessions());
  const canvas = $("chart");
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height || !rows.length) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const totals = [0n];
  for (const s of rows) {
    totals.push(totals.at(-1) + s.received - s.spent);
  }
  const values = totals.map(Number);
  const min = values.reduce((a,b) => Math.min(a,b), 0);
  const max = values.reduce((a,b) => Math.max(a,b), 0);
  const plotTop = 34, plotBottom = height - 8;
  const y = n => min === max ? (plotTop + plotBottom) / 2 : plotTop + (max-n)/(max-min) * (plotBottom-plotTop);
  const x = i => 27 + i/(values.length-1) * (width-34);
  const theme = getComputedStyle(document.documentElement);
  const chartLine = theme.getPropertyValue("--chart-line").trim() || "#f0c775";
  const line = new Path2D();
  values.forEach((v, i) => i ? line.lineTo(x(i), y(v)) : line.moveTo(x(i), y(v)));
  const area = new Path2D(line);
  area.lineTo(x(values.length-1), plotBottom);
  area.lineTo(x(0), plotBottom);
  area.closePath();
  const gradient = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
  gradient.addColorStop(0, `color-mix(in srgb, ${chartLine} 26%, transparent)`);
  gradient.addColorStop(1, `color-mix(in srgb, ${chartLine} 2%, transparent)`);
  ctx.fillStyle = gradient;
  ctx.fill(area);

  ctx.fillStyle = theme.getPropertyValue("--muted").trim() || "#bcc4c4";
  ctx.font = '10px "Atkinson Hyperlegible Next", sans-serif';
  ctx.textBaseline = "middle";
  ctx.fillText("0 K",2,y(0));
  ctx.strokeStyle = theme.getPropertyValue("--chart-grid").trim() || "#738086";
  ctx.setLineDash([3,5]);
  ctx.beginPath(); ctx.moveTo(24,y(0)); ctx.lineTo(width-4,y(0)); ctx.stroke();
  ctx.setLineDash([]);

  const selectedIndex = rows.findIndex(point => point.session?.id === selectedChartId && point.session);
  const labelIndex = selectedIndex < 0 ? values.length-1 : selectedIndex+1;
  const markerX = x(labelIndex), markerY = y(values[labelIndex]);
  ctx.beginPath();
  ctx.moveTo(markerX, markerY);
  ctx.lineTo(markerX, plotBottom);
  ctx.stroke();

  ctx.strokeStyle = chartLine; ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke(line);
  inspectablePoints = [];
  rows.forEach((point,index) => {
    const xPos = x(index+1);
    const yPos = y(values[index+1]);
    if (point.session) inspectablePoints.push({x:xPos,session:point.session});
    const selected = index+1 === labelIndex;
    if (rows.length > 100 && !selected && index !== rows.length-1) return;
    ctx.fillStyle = selected ? theme.getPropertyValue("--ink").trim() || "#fff" : chartLine;
    ctx.beginPath();
    ctx.arc(xPos,yPos,selected ? 4 : 2.4,0,Math.PI*2);
    ctx.fill();
  });

  const amount = money(totals[labelIndex]);
  ctx.font = '700 12px "Atkinson Hyperlegible Next", sans-serif';
  const labelWidth = Math.min(width-8, Math.ceil(ctx.measureText(amount).width)+16);
  const labelX = Math.min(width-4-labelWidth, Math.max(4, markerX-labelWidth/2));
  const labelY = markerY-29;
  ctx.beginPath();
  ctx.roundRect(labelX, labelY, labelWidth, 21, 5);
  ctx.fillStyle = theme.getPropertyValue("--recess");
  ctx.fill();
  ctx.strokeStyle = `color-mix(in srgb, ${chartLine} 42%, transparent)`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = chartLine;
  ctx.textAlign = "center";
  ctx.fillText(amount, labelX+labelWidth/2, labelY+11, labelWidth-12);
  canvas.setAttribute("aria-label", $("chart-label").textContent + " · point sélectionné " + amount + " · total " + money(totals.at(-1)) + ".");
}

function inspectChart(id) {
  const rows = chartPoints(visibleSessions()).flatMap(point => point.session ? [point.session] : []);
  const index = Math.max(0,rows.findIndex(session => session.id === id));
  const session = rows[index];
  $("chart-inspector").hidden = !session;
  selectedChartId = session?.id || "";
  if (!session) return;
  $("chart-prev").disabled = index === 0;
  $("chart-next").disabled = index === rows.length-1;
  const coefficient = session.coefficient ? " · " + number.format(session.coefficient) + " %" : "";
  $("chart-point").textContent = session.name + coefficient + " · "
    + number.format(session.cost) + " K investis · " + money(sessionBalance(session));
}

for (const [id, direction] of [["chart-prev",-1],["chart-next",1]]) {
  $(id).addEventListener("click", () => {
    const rows = chartPoints(visibleSessions());
    const index = rows.findIndex(point => point.session?.id === selectedChartId);
    inspectChart(rows[index+direction]?.session?.id || selectedChartId);
    queueChart();
  });
}
function selectChartPoint(event) {
  const x = event.clientX - $("chart").getBoundingClientRect().left;
  const closest = inspectablePoints.reduce((best, point) => !best || Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best,null);
  if (!closest || closest.session.id === selectedChartId) return;
  inspectChart(closest.session.id);
  queueChart();
}
$("chart").addEventListener("click", selectChartPoint);
$("chart").addEventListener("pointermove", event => {
  if (event.pointerType === "mouse") selectChartPoint(event);
});
$("chart-open").addEventListener("click", () => {
  const session = sessions.find(session => session.id === selectedChartId);
  if (session) showSession(session);
});

function renderHistory() {
  const period = periodSessions();
  const spentAll = period.reduce((sum,s) => sum + BigInt(s.cost), 0n);
  const runeValueAll = period.reduce((sum,s) => sum + BigInt(sessionRuneValue(s)), 0n);
  const items = period.reduce((sum,s) => sum + (s.itemCount || 1), 0);
  $("period-items").textContent = number.format(items) + (items > 1 ? " objets" : " objet") + " · ROI " + roiText(runeValueAll-spentAll,spentAll);
  $("period-title").textContent = $("period").value === "0" ? "Bénéfice estimé cumulé" : "Bénéfice estimé sur la période";
  const profit = runeValueAll-spentAll;
  $("history-profit").textContent = money(profit);
  colorAmount($("history-profit"),profit);
  $("total-cost").textContent = number.format(spentAll) + " K";
  $("total-stock").textContent = number.format(runeValueAll) + " K";
  const hasLegacy = sessions.some(session => !session.valuationOnly);
  $("history-legacy").hidden = !hasLegacy;
  if (!hasLegacy) {
    $("chart-mode").value = "session";
    $("history-status").value = "";
  }
  const canFilter = new Set(sessions.map(s => simplifyName(s.name))).size > 1;
  $("filter-wrap").hidden = !canFilter;
  if (!canFilter) $("filter").value = "";
  const rows = visibleSessions();
  $("history-tools").hidden = !sessions.length;
  $("history-select").hidden = !rows.length && !selectingHistory;
  const visibleIds = new Set(rows.map(session => session.id));
  for (const id of selectedHistoryIds) {
    if (!visibleIds.has(id)) selectedHistoryIds.delete(id);
  }
  updateHistorySelection();
  $("empty").hidden = $("empty-action").hidden = rows.length > 0;
  $("empty-action").textContent = sessions.length ? "Effacer les filtres" : "Saisir un brisage";
  $("empty").textContent = sessions.length ? "Aucun brisage pour ces filtres." : "Note un premier brisage pour comparer tes dépenses et la valeur de tes runes.";
  $("count").textContent = period.length + (period.length > 1 ? " brisages" : " brisage");
  $("chart-wrap").hidden = !rows.length;
  if (rows.length) {
    const points = chartPoints(rows);
    const cash = $("chart-mode").value === "cash";
    $("chart-period-wrap").hidden = !cash;
    $("chart-note").hidden = !cash;
    $("chart-label").textContent = cash ? "Solde sur la période" : rows.length === sessions.length ? "Évolution par lot" : "Évolution des lots filtrés";
    $("chart").hidden = !points.length;
    if (!points.length) $("chart-note").textContent = "Aucun mouvement sur cette période.";
    else $("chart-note").textContent = "Les anciens encaissements sans date sont rattachés au jour du brisage.";
    const spent = points.reduce((sum,s) => sum + s.spent, 0n);
    const received = points.reduce((sum,s) => sum + s.received, 0n);
    $("total-received").textContent = number.format(received) + " K";
    $("total").textContent = money(received - spent);
    colorAmount($("total"), received - spent);
    $("chart-axis").replaceChildren();
    for (const value of points.length ? ["Départ · 0 K", shortDate.format(new Date(points.at(-1).date))] : []) {
      const label = document.createElement("span");
      label.textContent = value;
      $("chart-axis").append(label);
    }
    inspectChart(selectedChartId || points.at(-1)?.session?.id);
    queueChart();
  }
  const sortedRows = rankSessions(rows);
  $("sessions").replaceChildren(...sortedRows.map((s, index) => {
    const li = document.createElement("li");
    li.className = "session-card";
    const summary = document.createElement(selectingHistory ? "label" : "button");
    summary.className = "session-summary";
    const label = fullDate.format(new Date(s.date));
    const status = s.valuationOnly ? "Estimé" : s.estimated ? (s.received ? "Vente partielle" : "Estimé") : "Encaissé";
    const balance = sessionBalance(s);
    const itemLabel = (s.itemCount > 1 ? s.itemCount + " × " : "") + s.name;
    const coefficientLabel = s.coefficient ? "Coef. " + number.format(s.coefficient) + " %" : "";
    const sessionLabel = [itemLabel, label, status, coefficientLabel, "solde " + money(balance)].filter(Boolean).join(", ");
    const thumb = document.createElement("span");
    thumb.className = "thumbnail";
    setPicture(thumb, s.icon, "◇");
    const name = document.createElement("strong");
    name.className = "session-name";
    name.textContent = itemLabel;
    const meta = document.createElement("span");
    meta.className = "session-meta";
    const date = document.createElement("span");
    date.className = "session-date";
    date.textContent = label;
    const state = document.createElement("span");
    state.className = "session-status";
    state.textContent = status;
    meta.append(date, state);
    if (coefficientLabel) {
      const coefficient = document.createElement("span");
      coefficient.textContent = coefficientLabel;
      meta.append(coefficient);
    }
    const amount = document.createElement("strong"); amount.className = "session-result";
    amount.textContent = money(balance); colorAmount(amount, balance);
    const roi = document.createElement("small");
    roi.textContent = roiText(balance, s.cost);
    amount.append(roi);
    summary.append(thumb, name, meta, amount);
    if (selectingHistory) {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "session-check";
      checkbox.id = "session-check-" + index;
      checkbox.checked = selectedHistoryIds.has(s.id);
      checkbox.setAttribute("aria-label", "Sélectionner " + sessionLabel);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedHistoryIds.add(s.id);
        else selectedHistoryIds.delete(s.id);
        updateHistorySelection();
      });
      summary.htmlFor = checkbox.id;
      li.append(checkbox, summary);
    } else {
      summary.type = "button";
      summary.title = "Voir le bilan";
      summary.setAttribute("aria-label", "Voir le bilan de " + sessionLabel);
      summary.addEventListener("click", () => showSession(s));
      const actions = document.createElement("div");
      actions.className = "session-actions";
      for (const [label, action] of [["Modifier", () => edit(s)], ["Nouveau lot", () => repeatSession(s)]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "text-btn";
        button.textContent = label;
        button.setAttribute("aria-label", label + " · " + itemLabel);
        button.addEventListener("click", action);
        actions.append(button);
      }
      li.append(summary, actions);
    }
    return li;
  }));
}

function applyState(m) {
  sessions = Array.isArray(m.sessions) ? m.sessions.slice().sort((a,b) => b.date-a.date) : [];
  $("receipt").hidden = true;
  $("clear-history").hidden = !sessions.length;
  lastPrices = new Map();
  for (const price of m.prices ?? []) {
    const key = priceKey(price.name,price.server);
    if (!lastPrices.has(key) || price.date > lastPrices.get(key).date) lastPrices.set(key,price);
  }
  if (m.opacity != null) {
    document.documentElement.style.setProperty("--surface-opacity", m.opacity + "%");
    $("opacity").value = String(m.opacity);
    $("opacity-value").textContent = m.opacity + " %";
  }
  if (!ready) {
    ready = true;
    const saved = readDraft();
    if (saved && (!saved.id || sessions.some(s => s.id === saved.id))) fillForm(saved);
  }
  const saved = pending && sessions.find(s => (pending.id ? s.id === pending.id : !pending.previous.has(s.id))
    && s.cost === pending.cost && s.gain === pending.gain && s.name === pending.name
    && s.estimated === pending.estimated && s.received === pending.received && s.itemCount === pending.itemCount
    && s.valuationOnly === pending.valuationOnly && s.forecast === pending.forecast);
  if (saved) {
    const edited = !!pending.id;
    pending = null;
    selectedChartId = saved.id;
    $("save").disabled = false;
    $("save").removeAttribute("aria-busy");
    resetForm();
    switchPage(true);
    const receipt = $("receipt");
    receipt.hidden = false;
    receipt.textContent = (edited ? "Mis à jour" : "Enregistré") + " · " + saved.name + " ›";
    const line = document.createElement("strong");
    line.textContent = "Résultat " + money(sessionBalance(saved)) + (saved.forecast == null ? "" : " · Écart " + money(sessionRuneValue(saved) - saved.forecast));
    receipt.append(line);
    receipt.onclick = () => showSession(saved);
    receipt.focus({preventScroll:true});
    if (!edited) document.dispatchEvent(new CustomEvent("vibetelier:result",{detail:{profit:sessionBalance(saved),name:saved.name,icon:safeIcon(saved.icon)}}));
  } else if (!$("history").hidden) renderHistory();
  if (selected) renderItemField();
  if (compact) renderMini();
}

function validCoefficient(value) {
  return Number.isFinite(value) && value >= 1 && value <= 4000
    && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

function coefficientValue(input) {
  const raw = input.value.replace(/[ \u00a0\u202f]/g,"").replace(",",".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
  const value = Number(raw);
  return validCoefficient(value) ? value : null;
}

const coefficientFields = new Set(["coefficient","craft-target","craft-reference-coef"]);
function readSimulationInput(id) {
  return coefficientFields.has(id) ? coefficientValue($(id)) : numericValue($(id));
}

function simulationResult([cost, value, reference, target, count = 1, referenceCount = 1]) {
  const validCount = count => Number.isSafeInteger(count) && count >= 1 && count <= 99999;
  const ready = Number.isSafeInteger(cost) && cost >= 0 && Number.isSafeInteger(value) && value >= 0
    && validCoefficient(reference) && validCount(count) && validCount(referenceCount);
  if (!ready) return {ready,projected:null,threshold:null,profit:null};
  const revenue = BigInt(value) * BigInt(count);
  const basis = BigInt(Math.round(reference * 100)) * BigInt(referenceCount);
  const projected = validCoefficient(target) ? revenue * BigInt(Math.round(target * 100)) / basis : null;
  const threshold = revenue ? (BigInt(cost) * basis + revenue - 1n) / revenue : null;
  return { ready, projected, threshold, profit: projected === null ? null : projected - BigInt(cost) };
}

function formatThreshold(ready, threshold, cost) {
  if (!ready) return "—";
  if (threshold === null) return cost ? "Inatteignable" : "1 %";
  return threshold > 400000n ? "Au-delà de 4 000 %" : number.format(Number(threshold > 100n ? threshold : 100n) / 100) + " %";
}

function receive(message) {
  const m = typeof message === "string" ? JSON.parse(message) : message;
  switch (m.type || m.action) {
    case "scan": case "scanning": case "scan-key": window.receiveSmartScan?.(m); break;

    case "state": applyState(m); break;
    case "results": showMatches(m); break;
    case "recipe": receiveRecipe(m); break;
    case "notice": announce(m.message); break;
    case "hotkey":
      $("hotkey-choice").value = m.key;
      $("hide").title = m.available ? "Masquer ou afficher avec Ctrl+Alt+" + m.key : "Masquer la fenêtre";
      if (!m.available && $("hotkey-notice").hidden) {
        $("hotkey-notice").textContent = "Raccourci indisponible. Essaie une autre combinaison.";
        $("hotkey-notice").hidden = false;
      }
      break;
    case "hotkey-conflict":
      $("hotkey-notice").textContent = "Ctrl+Alt+" + m.key + " est déjà utilisé.";
      $("hotkey-notice").hidden = false;
      break;
    case "history-action-error": showActionError(m.message); break;
    case "history-action-done": {
      setHistoryActionPending(false);
      $("history-action").close();
      if (m.kind === "delete-sessions") {
        if (m.ids.includes(editId)) resetForm();
        selectingHistory = false;
        selectedHistoryIds.clear();
        renderHistory();
        ($("history-select").hidden ? $("tab-history") : $("history-select")).focus();
        announce(m.ids.length === 1 ? "Brisage supprimé." : `${number.format(m.ids.length)} brisages supprimés.`);
      } else {
        const session = sessions.find(s => s.id === m.id);
        if (session) showSession(session);
      }
      break;
    }
    case "history-cleared":
      selectingHistory = false;
      selectedHistoryIds.clear();
      clearingHistory = false;
      $("clear-history-confirm").disabled = false;
      $("clear-history-cancel").disabled = false;
      $("clear-history-dialog").close();
      if (editId) resetForm();
      $("history-status").value = "";
      $("history-sort").value = "recent";
      switchPage("history");
      $("tab-history").focus();
      announce("Historique effacé.");
      break;
    case "clear-history-error":
      clearingHistory = false;
      $("clear-history-confirm").disabled = false;
      $("clear-history-cancel").disabled = false;
      $("clear-history-error").hidden = false;
      $("clear-history-error").textContent = m.message || "Impossible d’effacer l’historique.";
      break;
    case "error":
      pending = null;
      $("save").disabled = false;
      $("save").removeAttribute("aria-busy");
      $("save").textContent = editId ? "Enregistrer les modifications" : "Noter le brisage";
      announce(m.message || "Enregistrement impossible.", true);
      if (!$("entry").hidden) $("notice").scrollIntoView({block:"nearest"});
      break;
  }
}

$("item").addEventListener("input", search);
$("forecast").addEventListener("input", () => { delete $("forecast").dataset.source; });
$("period").addEventListener("change", renderHistory);
$("item").addEventListener("blur", closeMatches);
$("item").addEventListener("keydown", event => {
  if ($("suggest").hidden || event.ctrlKey) return;
  if (event.key === "Escape") { closeMatches(); event.preventDefault(); return; }
  if (!matches.length) return;
  if (event.key === "Enter") { event.preventDefault(); choose(active >= 0 ? active : 0); return; }
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  active = event.key === "ArrowDown" ? (active+1)%matches.length : (active < 0 ? matches.length-1 : (active-1+matches.length)%matches.length);
  Array.from($("matches").children).forEach((opt,i) => opt.setAttribute("aria-selected", String(active === i)));
  const option = $("matches").children[active];
  $("item").setAttribute("aria-activedescendant", option.id);
  option.scrollIntoView({block:"nearest"});
});
$("form").addEventListener("input", event => {
  if (event.target.setCustomValidity) event.target.setCustomValidity("");
  announce(); renderProfit(); storeDraft();
});
$("entry-count").addEventListener("input", () => {
  const value = numericValue($("entry-count"));
  if (value >= 1 && value <= 99999) itemCount = value;
});
$("sale-state").addEventListener("change", event => {
  if (event.target.value === "paid") {
    $("gain").value = "";
    $("gain").setCustomValidity("");
    renderProfit();
    storeDraft();
    $("gain").focus();
    announce("Saisis le total net des ventes, ventes précédentes comprises.");
  }
});
$("form").addEventListener("submit", event => {
  event.preventDefault();
  if (pending || !ready) return;
  const name = $("item").value.trim();
  const cost = numericValue($("cost")), gain = numericValue($("gain"));
  $("item").setCustomValidity(name ? "" : "Indique le nom de l’item.");
  for (const [id, value] of [["cost",cost],["gain",gain]]) {
    $(id).setCustomValidity(value === null ? "Saisis un nombre entier positif ou nul en kamas." : "");
  }
  const coef = $("coefficient");
  const coefficient = coefficientValue(coef);
  coef.setCustomValidity(!coef.value.trim() || coefficient !== null
    ? "" : "Indique un coefficient de 1 à 4 000 %.");
  const forecastField = $("forecast");
  const forecast = numericValue(forecastField);
  forecastField.setCustomValidity(forecastField.value.trim() && forecast === null ? "Saisis une prévision entière en kamas." : "");
  const entryCount = numericValue($("entry-count"));
  $("entry-count").setCustomValidity(entryCount >= 1 && entryCount <= 99999 ? "" : "Indique un nombre d’items de 1 à 99 999.");
  const received = partialReceived();
  const receivedError = received === null || (gain !== null && !Number.isSafeInteger(gain + received));
  $("received").setCustomValidity(receivedError ? "Vérifie le montant encaissé en kamas." : "");
  if (!$("form").reportValidity()) return;
  const data = {id: editId, itemId: selected?.itemId || 0, name, icon: selected?.icon || "", cost, gain,
    estimated:saleIsEstimated(), ingredients, coefficient, received, itemCount:entryCount, server:activeServer, forecast, valuationOnly};
  pending = {...data, previous: new Set(sessions.map(s => s.id))};
  $("save").disabled = true;
  $("save").setAttribute("aria-busy", "true");
  $("save").textContent = "Enregistrement…";
  send("save", data);
});
$("cancel").addEventListener("click", () => { if (!pending) { resetForm(); switchPage(true); } });
$("tab-history").addEventListener("click", () => switchPage(true));
$("tab-entry").addEventListener("click", () => switchPage(false));
$("empty-action").onclick = () => {
  if (!sessions.length) {
    switchPage("entry");
    $("item").focus();
    return;
  }
  $("period").value = "0";
  $("filter").value = $("history-status").value = "";
  $("chart-mode").value = "session";
  renderHistory();
  $("period").focus();
};
$("filter").addEventListener("input", renderHistory);
$("chart-mode").addEventListener("change", renderHistory);
$("chart-period").addEventListener("change", renderHistory);
$("hotkey-choice").addEventListener("change", event => {
  $("hotkey-notice").hidden = true;
  send("set-hotkey", {key:event.target.value});
});
$("history-settings").addEventListener("click", () => $("history-data").showModal());
$("history-data-close").addEventListener("click", () => $("history-data").close());
for (const [id,action] of [["export-history","export-backup"],["restore-history","restore-backup"]]) {
  $(id).addEventListener("click", () => {
    $("history-data").close();
    send(action);
  });
}
$("clear-history").addEventListener("click", () => {
  if (!sessions.length || pending || clearingHistory) return;
  const count = sessions.length;
  const records = count === 1 ? "le seul brisage enregistré" : `les ${number.format(count)} brisages enregistrés`;
  $("clear-history-description").textContent = `Tu vas effacer ${records}, filtres compris. Cette action est définitive.`;
  $("clear-history-error").hidden = true;
  $("history-data").close();
  $("clear-history-dialog").showModal();
  $("clear-history-cancel").focus();
});
$("clear-history-cancel").addEventListener("click", () => {
  $("clear-history-dialog").close();
  $("history-data").showModal();
  $("clear-history").focus();
});
$("clear-history-dialog").addEventListener("cancel", event => {
  if (clearingHistory) event.preventDefault();
});
$("clear-history-confirm").addEventListener("click", () => {
  if (clearingHistory || !$("clear-history-dialog").open) return;
  clearingHistory = true;
  $("clear-history-confirm").disabled = true;
  $("clear-history-cancel").disabled = true;
  $("clear-history-error").hidden = true;
  send("clear-history");
});
$("history-status").addEventListener("change", renderHistory);
$("history-sort").addEventListener("change", renderHistory);
$("fold").addEventListener("click", toggleCompact);
$("mini-add").addEventListener("click", () => {
  if (compact) toggleCompact();
  switchPage(false);
  ($("item").value.trim() ? $("cost") : $("item")).focus();
});
$("hide").title = "Masquer ou afficher avec Ctrl+Alt+B";
$("hide").addEventListener("click", () => send("hide"));
$("quit").addEventListener("click", () => send("close"));
$("handle").addEventListener("pointerdown", e => { if (e.button === 0) send("drag"); });
const resizeGrip = $("resize-grip");
let resizeOrigin = null;
resizeGrip.addEventListener("pointerdown", event => {
  if (event.button !== 0) return;
  resizeOrigin = { x:event.screenX, y:event.screenY, width:innerWidth, height:innerHeight };
  resizeGrip.setPointerCapture(event.pointerId);
});
resizeGrip.addEventListener("pointermove", event => {
  if (!resizeOrigin || !(event.buttons & 1)) return;
  send("resize-to", {
    width: Math.round(resizeOrigin.width + event.screenX - resizeOrigin.x),
    height: Math.round(resizeOrigin.height + event.screenY - resizeOrigin.y)
  });
});
resizeGrip.addEventListener("lostpointercapture", () => { resizeOrigin = null; });
$("resize-grip").addEventListener("keydown", event => {
  const steps = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] };
  const step = steps[event.key];
  if (!step) return;
  event.preventDefault();
  send("resize-step", {x:step[0], y:step[1]});
});
$("settings-btn").addEventListener("click", () => {
  $("settings").hidden = !$("settings").hidden;
  if (!$("settings").hidden) $("content").scrollTop = 0;
  $("settings-btn").setAttribute("aria-expanded", String(!$("settings").hidden));
  if (!$("settings").hidden) $("opacity").focus({preventScroll:true});
});
$("opacity").addEventListener("input", () => {
  const value = Number($("opacity").value);
  document.documentElement.style.setProperty("--surface-opacity", value + "%");
  $("opacity-value").textContent = value + " %"; send("opacity", { value });
});
window.addEventListener("resize", queueChart);
document.addEventListener("vibetelier:theme", queueChart);
const formattedFields = new Set(["cost","gain","received","forecast","coefficient",...craftEstimateFields]);
document.addEventListener("focusout", event => {
  const field = event.target;
  if (!formattedFields.has(field.id) && field.dataset?.field !== "unitPrice") return;
  const value = coefficientFields.has(field.id) ? coefficientValue(field) : numericValue(field);
  if (value !== null) field.value = number.format(value);
});
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing) return;
  if (event.key === "Escape" && !$("settings").hidden && !document.querySelector("dialog[open]")) {
    $("settings-btn").click();
    $("settings-btn").focus();
    return;
  }
  if (event.ctrlKey && event.key === "Enter" && !event.altKey && !event.shiftKey && !compact) {
    const modal = document.querySelector("dialog[open]");
    if ((modal === $("craft") && event.target.closest("dialog") === modal) || (!modal && !$("entry").hidden && $("settings").hidden)) {
      event.preventDefault();
      if (!event.repeat) (modal ? $("craft-form") : $("form")).requestSubmit();
    }
    return;
  }
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || document.querySelector("dialog[open]")) return;
  const pages = { "1":"entry", "2":"history", k:"entry" };
  const page = pages[event.key.toLowerCase()] || pages[event.code.replace(/^Digit/, "")];
  if (!page) return;
  event.preventDefault();
  if (compact) toggleCompact();
  switchPage(page);
  (event.key.toLowerCase() === "k" ? $("item") : $("tab-" + page)).focus();
});
if (bridge) {
  bridge.addEventListener("message", e => receive(e.data));
  send("ready");
} else {
  $("save").disabled = true;
  announce("Ouvre Le Vibetelier pour enregistrer tes sessions.", true);
}


