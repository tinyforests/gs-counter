/* Shared species picker for the sale and stock adders. No network or writes. */
(() => {
  const plants = ((window.GS_PLANT_SPECIES || {}).plants || []);
  const formats = ((window.GS_PLANT_SPECIES || {}).formats || []);
  const normalise = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const label = p => p.scientificName + (p.commonNames.length ? ' — ' + p.commonNames[0] : '');
  const priceLabel = f => '$' + Number(f.price).toFixed(2) + ' incl. GST';
  function mount(host, prefix) {
    if (!host || !plants.length) return;
    const size = document.getElementById(prefix + 'Size');
    size.replaceChildren(new Option('Choose a size', ''));
    formats.forEach(f => size.append(new Option(f.label + ' · ' + priceLabel(f), f.id)));
    size.onchange = () => {
      const format = formats.find(f => f.id === size.value);
      if (format) document.getElementById(prefix + 'Price').value = format.price;
    };
    const details = document.createElement('details');
    details.className = 'plant-picker';
    const summary = document.createElement('summary');
    summary.textContent = 'Plants of Place · ' + plants.length + ' species';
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
    note.textContent = formats.map(f => f.label + ' ' + priceLabel(f) + ', ' + f.fulfilment.toLowerCase()).join(' · ') + '. Check the plant is on hand before recording an in-studio sale.';
    details.append(summary, searchLabel, count, results, note); host.append(details);
    function render() {
      const query = normalise(search.value);
      const matches = plants.filter(p => normalise(p.scientificName + ' ' + p.commonNames.join(' ')).includes(query));
      count.textContent = matches.length + ' matches' + (matches.length > 20 ? ' · showing first 20, keep typing to narrow the list' : '');
      results.replaceChildren();
      matches.slice(0, 20).forEach(p => {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn ghost';
        button.textContent = label(p);
        button.addEventListener('click', () => {
          const name = document.getElementById(prefix + 'Name');
          name.value = label(p); name.dataset.scientificName = p.scientificName;
          const keep = document.getElementById(prefix + 'Keep'); if (keep) keep.checked = true;
          const fields = document.getElementById(prefix + 'PlantFields'); if (fields) fields.hidden = false;
          details.open = false;
          const size = document.getElementById(prefix + 'Size'); if (size) size.focus();
        });
        results.append(button);
      });
    }
    search.addEventListener('input', render); render();
  }
  function fields(prefix) {
    const name = document.getElementById(prefix + 'Name');
    const scientificName = name && name.dataset.scientificName;
    if (!scientificName) return {};
    // If staff replace the selected name with an unrelated item, do not carry
    // botanical identity to the new item. Common-name edits retain identity.
    if (name.value !== scientificName && !name.value.startsWith(scientificName + ' — ')) return {};
    const size = document.getElementById(prefix + 'Size');
    return { scientificName, plantSize: String(size && size.value || '').trim() };
  }
  window.GSPlantPicker = { mount, fields, normalise, formatLabel: id => (formats.find(f => f.id === id) || {}).label || id };
})();
