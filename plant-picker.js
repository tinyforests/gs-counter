/* Shared species picker for the sale and stock adders. No network or writes. */
(() => {
  const catalogue = ((window.GS_PLANT_SPECIES || {}).plants || []);
  const formats = ((window.GS_PLANT_SPECIES || {}).formats || []);
  const clean = s => String(s || '').trim().replace(/\s+/g, ' ');
  const normalise = s => clean(s).toLowerCase();
  // Never promote a free-text item label to a public botanical identity.
  function species(items) {
    const byName = new Map(catalogue.map(p => [normalise(p.scientificName), p]));
    for (const item of items) {
      const key = normalise(item.scientificName);
      if (key && validName(item.scientificName) && !item.archived && item.plantSize && !byName.has(key)) {
        byName.set(key, {scientificName:clean(item.scientificName), commonNames:[]});
      }
    }
    return byName;
  }
  function validName(value) {
    return Array.from(clean(value)).length <= 150 && /\p{L}/u.test(value) &&
      !/[\p{Cc}\p{Cf}@<>]/u.test(value) && !value.includes('://') && !/\bwww\./i.test(value) &&
      !/(?:\d[\s().+-]*){8}/u.test(value) && !/(?:^|\s)(?:14\s*cm(?:\s+pot)?|tubestock)$/i.test(value.trim());
  }
  const label = p => p.scientificName + (p.commonNames.length ? ' — ' + p.commonNames[0] : '');
  function mount(host, prefix, getItems) {
    if (!host || !formats.length) return;
    const byId = suffix => document.getElementById(prefix + suffix);
    const adder = host.closest('details.custom');
    const heading = adder.querySelector('summary');
    const name = byId('Name'), price = byId('Price'), keep = byId('Keep');
    const priceLabel = f => '$' + f.price.toFixed(2) + ' incl GST';
    function setPrice(value) {
      price.value = value;
      price.dispatchEvent(new Event('input', {bubbles:true}));
    }
    const fields = byId('PlantFields'), submit = byId('Add');
    const listing = byId('Listing'), category = byId('Category'), publication = byId('Publication');
    const actions = byId('EntryActions');
    function toggle(kind, label){
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'entry-toggle';
      button.id = prefix + 'New' + kind;
      button.textContent = label;
      button.setAttribute('aria-controls', adder.id);
      actions.append(button);
      return button;
    }
    const item = toggle('Item','Add a new item');
    const start = toggle('Plant','Add a new plant');
    heading.hidden = true;
    function syncButtons(){
      const plant = !fields.hidden;
      item.setAttribute('aria-expanded', String(adder.open && !plant));
      start.setAttribute('aria-expanded', String(adder.open && plant));
    }
    syncButtons();
    const botanical = document.createElement('label');
    botanical.className = 'field'; botanical.hidden = true;
    const title = document.createElement('span');
    title.textContent = 'Botanical name, including cultivar if applicable';
    const entry = document.createElement('input');
    entry.id = prefix + 'Botanical'; entry.className = 'small'; entry.autocomplete = 'off';
    entry.spellcheck = false; entry.placeholder = "e.g. Correa alba 'Star Showers'";
    botanical.append(title, entry);
    const visibility = document.createElement('p');
    visibility.className = 'note'; visibility.hidden = true;
    visibility.setAttribute('role', 'status');
    function explain() {
      visibility.textContent = keep && !keep.checked
        ? 'This plant is only in the sale. Saving it to the item list publishes it on Plants of Place.'
        : 'Saving publishes this plant and its price on Plants of Place for enquiries. Enter a positive count in Stock to show it as in stock. Keep contact details out of the botanical name.';
      submit.textContent = keep && !keep.checked ? 'Add to sale' : 'Save plant';
    }
    function shopListing(reset = false) {
      if (!category) { adder.dispatchEvent(new Event('listingchange')); return; }
      const plant = !fields.hidden;
      listing.hidden = plant;
      category.disabled = plant || !!(keep && (!keep.checked || keep.disabled));
      if (reset || category.disabled) category.value = '';
      adder.dispatchEvent(new Event('listingchange'));
      adder.toggleAttribute('data-shop-entry', !!category.value);
      if (plant) return;
      if (category.value) {
        publication.textContent = (category.value === 'books' ? 'Enter the final book price including GST. ' : '') +
          'Goes live immediately for enquiries until stock is counted. ' +
          (category.value === 'objects' ? 'Auburn collection only.' : 'Auburn collection or postage within Australia.');
        submit.textContent = keep ? 'Publish & add to sale' : 'Publish item';
      } else {
        publication.textContent = category.disabled ? 'Tick “Save it to the item list too” to choose a shop category.' : 'Choose a category to publish on the shop.';
        submit.textContent = keep ? 'Add to sale' : 'Add';
      }
    }
    if (category) category.onchange = () => shopListing();
    shopListing(true);
    function mode(active, fresh) {
      fields.hidden = visibility.hidden = !active;
      botanical.hidden = !fresh;
      name.closest('label').hidden = !!fresh;
      if (keep && !keep.disabled) keep.checked = active;
      if (active) adder.dataset.plantEntry = 'true';
      else delete adder.dataset.plantEntry;
      syncButtons();
      if (active) explain(); else submit.textContent = 'Add';
      shopListing(true);
    }
    if (keep) keep.onchange = () => { if (!visibility.hidden) explain(); else shopListing(true); };
    function openEntry(plant){
      if (submit.disabled) return;
      const changeMode = plant === fields.hidden;
      adder.open = changeMode || !adder.open;
      if (!changeMode) {
        syncButtons();
        if (!adder.open) shopListing(true);
        if (adder.open) (plant ? botanical.hidden ? size : entry : name).focus();
        return;
      }
      details.open = false;
      delete name.dataset.scientificName;
      name.value = entry.value = size.value = '';
      setPrice('');
      mode(plant, plant);
      (plant ? entry : name).focus();
    }
    item.onclick = () => openEntry(false);
    start.onclick = () => openEntry(true);
    const size = document.getElementById(prefix + 'Size');
    size.replaceChildren(new Option('Choose a size', ''));
    formats.forEach(f => size.append(new Option(f.label + ' · ' + priceLabel(f), f.id)));
    size.onchange = () => {
      const format = formats.find(f => f.id === size.value);
      setPrice(format ? format.price : '');
    };
    const details = document.createElement('details');
    details.className = 'plant-picker';
    const summary = document.createElement('summary');
    const searchLabel = document.createElement('label');
    searchLabel.className = 'field';
    const labelText = document.createElement('span');
    labelText.textContent = 'Find a plant by scientific or common name';
    const search = document.createElement('input');
    search.type = 'search'; search.className = 'small'; search.autocomplete = 'off';
    search.id = prefix + 'PlantFind';
    searchLabel.append(labelText, search);
    const count = document.createElement('p'); count.className = 'note'; count.setAttribute('aria-live', 'polite');
    const results = document.createElement('div'); results.className = 'plant-picker-results';
    const note = document.createElement('p'); note.className = 'note';
    note.textContent = formats.map(f => f.label + ' ' + priceLabel(f) + ' · ' + f.fulfilment).join('. ') + '. Check the plant is on hand before recording an in-studio sale.';
    details.append(summary, searchLabel, count, results, note);
    host.append(details, visibility, botanical);
    function render() {
      const plants = Array.from(species(getItems()).values());
      summary.textContent = 'Find an existing plant · ' + plants.length + ' species';
      const query = normalise(search.value);
      const matches = plants.filter(p => normalise(p.scientificName + ' ' + p.commonNames.join(' ')).includes(query));
      count.textContent = matches.length + (matches.length === 1 ? ' match' : ' matches') + (matches.length > 20 ? ' · showing first 20, keep typing to narrow the list' : '');
      results.replaceChildren();
      matches.slice(0, 20).forEach(p => {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn ghost';
        button.textContent = label(p);
        button.addEventListener('click', () => {
          mode(true, false);
          name.value = label(p); name.dataset.scientificName = p.scientificName;
          size.value = '';
          setPrice('');
          details.open = false;
          size.focus();
        });
        results.append(button);
      });
    }
    name.oninput = () => {
      if (name.dataset.scientificName && !fieldsFor(prefix).scientificName) {
        delete name.dataset.scientificName; mode(false, false);
      }
    };
    search.addEventListener('input', render); render();
  }
  function fieldsFor(prefix) {
    const name = document.getElementById(prefix + 'Name');
    const scientificName = name && name.dataset.scientificName;
    if (!scientificName) return {};
    // If staff replace the selected name with an unrelated item, do not carry
    // botanical identity to the new item. Common-name edits retain identity.
    if (name.value !== scientificName && !name.value.startsWith(scientificName + ' — ')) return {};
    return { scientificName };
  }
  function readPlant(prefix, items, retailFromTag) {
    const entry = document.getElementById(prefix + 'Botanical');
    const fresh = entry && !entry.closest('label').hidden;
    const selected = fieldsFor(prefix);
    if (!fresh && !selected.scientificName) return null;
    if (fresh && !validName(entry.value)) return {error:'Enter a botanical name only, up to 150 characters. Choose the size separately.'};
    const rawName = fresh ? clean(entry.value) : selected.scientificName;
    const match = species(items).get(normalise(rawName));
    const scientificName = match?.scientificName || rawName;
    const plantSize = document.getElementById(prefix + 'Size').value;
    const format = formats.find(f => f.id === plantSize);
    const price = retailFromTag(document.getElementById(prefix + 'Price').value, undefined, true);
    if (!format || !price) return {error:'Choose a plant size and enter a positive price with up to two decimal places.'};
    const existing = items.find(i => !i.archived && normalise(i.scientificName) === normalise(scientificName)
      && normalise(i.plantSize) === normalise(plantSize));
    const display = fresh ? (match ? label(match) : scientificName) : document.getElementById(prefix + 'Name').value.trim();
    return {name:display + ' · ' + format.label, price, plant:{scientificName, plantSize}, existing};
  }
  window.GSPlantPicker = {mount, readPlant, normalise,
    formatLabel:id => (formats.find(f => f.id === id) || {}).label || id};
})();
