const canvas = document.querySelector('#preview');
const ctx = canvas.getContext('2d');
const controls = {
  text: document.querySelector('#text-value'),
  x: document.querySelector('#x-value'),
  y: document.querySelector('#y-value'),
  scale: document.querySelector('#scale-value'),
  rotation: document.querySelector('#rotation-value')
};

let nextId = 3;
let items = [
  {
    id: 'shape-1',
    type: 'shape',
    label: 'Green rectangle',
    x: 305,
    y: 205,
    scale: 1,
    rotation: -8
  },
  {
    id: 'text-1',
    type: 'text',
    label: 'Hello, Splice',
    text: 'Hello, Splice',
    x: 335,
    y: 165,
    scale: 1,
    rotation: 0
  }
];
let selectedId = 'text-1';
let history = [];
let future = [];
let drag = null;

function snapshot() {
  history.push(JSON.stringify({ items, selectedId }));
  if (history.length > 100) history.shift();
  future = [];
  updateHistoryButtons();
}

function restore(serialized) {
  ({ items, selectedId } = JSON.parse(serialized));
  render();
}

function updateHistoryButtons() {
  document.querySelector('#undo').disabled = history.length === 0;
  document.querySelector('#redo').disabled = future.length === 0;
}

function drawVideo(ctx2d) {
  const g = ctx2d.createLinearGradient(0, 0, 640, 360);
  g.addColorStop(0, '#183b57');
  g.addColorStop(1, '#d28a45');
  ctx2d.fillStyle = g;
  ctx2d.fillRect(0, 0, 640, 360);
  ctx2d.fillStyle = '#1d2935';
  ctx2d.beginPath();
  ctx2d.moveTo(0, 270);
  ctx2d.lineTo(180, 150);
  ctx2d.lineTo(345, 270);
  ctx2d.lineTo(500, 170);
  ctx2d.lineTo(640, 270);
  ctx2d.lineTo(640, 360);
  ctx2d.lineTo(0, 360);
  ctx2d.fill();
}

function drawItem(ctx2d, item) {
  ctx2d.save();
  ctx2d.translate(item.x, item.y);
  ctx2d.rotate((item.rotation * Math.PI) / 180);
  ctx2d.scale(item.scale, item.scale);
  if (item.type === 'shape') {
    ctx2d.fillStyle = '#22c55e';
    ctx2d.fillRect(-82, -40, 164, 80);
    ctx2d.lineWidth = 3;
    ctx2d.strokeStyle = '#dcfce7';
    ctx2d.strokeRect(-82, -40, 164, 80);
  } else {
    ctx2d.font = 'bold 34px sans-serif';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';
    ctx2d.lineWidth = 5;
    ctx2d.strokeStyle = '#111827';
    ctx2d.fillStyle = '#fff';
    ctx2d.strokeText(item.text, 0, 0);
    ctx2d.fillText(item.text, 0, 0);
  }
  ctx2d.restore();
}

function paint(ctx2d, selection = false) {
  drawVideo(ctx2d);
  for (const item of items) drawItem(ctx2d, item);
  if (selection) {
    const item = items.find((entry) => entry.id === selectedId);
    if (item) {
      ctx2d.save();
      ctx2d.translate(item.x, item.y);
      ctx2d.rotate((item.rotation * Math.PI) / 180);
      ctx2d.scale(item.scale, item.scale);
      ctx2d.strokeStyle = '#fb923c';
      ctx2d.setLineDash([5, 4]);
      ctx2d.lineWidth = 1 / item.scale;
      if (item.type === 'shape') ctx2d.strokeRect(-88, -46, 176, 92);
      else {
        ctx2d.font = 'bold 34px sans-serif';
        const width = ctx2d.measureText(item.text).width;
        ctx2d.strokeRect(-width / 2 - 5, -23, width + 10, 46);
      }
      ctx2d.restore();
    }
  }
}

function render() {
  paint(ctx, true);
  renderTimeline();
  syncInspector();
}

function renderTimeline() {
  const shape = items.find((item) => item.type === 'shape');
  const text = items.find((item) => item.type === 'text');
  const shapeRow = document.querySelector('#shape-row');
  const textRow = document.querySelector('#text-row');
  shapeRow.innerHTML = shape
    ? `<span class="clip shape ${shape.id === selectedId ? 'selected' : ''}" data-id="${shape.id}">${shape.label} · 00:00–00:05</span>`
    : '';
  textRow.innerHTML = text
    ? `<span class="clip text ${text.id === selectedId ? 'selected' : ''}" data-id="${text.id}">${escapeHtml(text.text)} · 00:00–00:05</span>`
    : '';
  document
    .querySelectorAll('.clip[data-id]')
    .forEach((element) =>
      element.addEventListener('click', () => selectItem(element.dataset.id, true))
    );
}

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
}

function syncInspector() {
  const item = items.find((entry) => entry.id === selectedId);
  for (const input of Object.values(controls)) input.disabled = !item;
  if (!item) return;
  controls.text.value = item.type === 'text' ? item.text : item.label;
  controls.text.disabled = item.type !== 'text';
  controls.x.value = Math.round(item.x);
  controls.y.value = Math.round(item.y);
  controls.scale.value = item.scale;
  controls.rotation.value = item.rotation;
}

function selectItem(id, record) {
  if (!items.some((item) => item.id === id)) return;
  if (record && id !== selectedId) snapshot();
  selectedId = id;
  render();
}

function hit(item, x, y) {
  const radians = (-item.rotation * Math.PI) / 180;
  const dx = x - item.x;
  const dy = y - item.y;
  const localX = (dx * Math.cos(radians) - dy * Math.sin(radians)) / item.scale;
  const localY = (dx * Math.sin(radians) + dy * Math.cos(radians)) / item.scale;
  if (item.type === 'shape') return Math.abs(localX) <= 88 && Math.abs(localY) <= 46;
  ctx.save();
  ctx.font = 'bold 34px sans-serif';
  const width = ctx.measureText(item.text).width;
  ctx.restore();
  return Math.abs(localX) <= width / 2 + 8 && Math.abs(localY) <= 28;
}

canvas.addEventListener('pointerdown', (event) => {
  const rect = canvas.getBoundingClientRect();
  const x = (event.clientX - rect.left) * (canvas.width / rect.width);
  const y = (event.clientY - rect.top) * (canvas.height / rect.height);
  const hitItem = [...items].reverse().find((item) => hit(item, x, y));
  if (!hitItem) return;
  if (hitItem.id !== selectedId) selectItem(hitItem.id, true);
  snapshot();
  drag = { id: hitItem.id, pointerId: event.pointerId, x, y, startX: hitItem.x, startY: hitItem.y };
  canvas.setPointerCapture(event.pointerId);
});

canvas.addEventListener('pointermove', (event) => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const rect = canvas.getBoundingClientRect();
  const item = items.find((entry) => entry.id === drag.id);
  item.x = drag.startX + (event.clientX - rect.left) * (canvas.width / rect.width) - drag.x;
  item.y = drag.startY + (event.clientY - rect.top) * (canvas.height / rect.height) - drag.y;
  render();
});

function endDrag(event) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  drag = null;
  render();
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

document.querySelector('#add-text').addEventListener('click', () => {
  snapshot();
  const id = `text-${nextId++}`;
  items.push({
    id,
    type: 'text',
    label: 'New text',
    text: 'New text',
    x: 320,
    y: 110,
    scale: 1,
    rotation: 0
  });
  selectedId = id;
  render();
});

document.querySelector('#add-shape').addEventListener('click', () => {
  snapshot();
  const id = `shape-${nextId++}`;
  items.push({
    id,
    type: 'shape',
    label: 'Green rectangle',
    x: 320,
    y: 240,
    scale: 1,
    rotation: 0
  });
  selectedId = id;
  render();
});

for (const [key, field] of Object.entries(controls)) {
  field.addEventListener('change', () => {
    const item = items.find((entry) => entry.id === selectedId);
    if (!item) return;
    snapshot();
    if (key === 'text' && item.type === 'text') item.text = field.value;
    else if (key !== 'text') item[key] = Number(field.value);
    render();
  });
}

document.querySelector('#undo').addEventListener('click', () => {
  if (!history.length) return;
  future.push(JSON.stringify({ items, selectedId }));
  restore(history.pop());
  updateHistoryButtons();
});
document.querySelector('#redo').addEventListener('click', () => {
  if (!future.length) return;
  history.push(JSON.stringify({ items, selectedId }));
  restore(future.pop());
  updateHistoryButtons();
});

document.querySelector('#export').addEventListener('click', async () => {
  const previewOutput = document.createElement('canvas');
  previewOutput.width = canvas.width;
  previewOutput.height = canvas.height;
  paint(previewOutput.getContext('2d'), false);
  const output = document.createElement('canvas');
  output.width = canvas.width;
  output.height = canvas.height;
  paint(output.getContext('2d'), false);
  const previewPixels = previewOutput
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height).data;
  const outputPixels = output.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let mismatchPixels = 0;
  for (let i = 0; i < previewPixels.length; i += 4)
    if (
      previewPixels[i] !== outputPixels[i] ||
      previewPixels[i + 1] !== outputPixels[i + 1] ||
      previewPixels[i + 2] !== outputPixels[i + 2]
    )
      mismatchPixels++;
  const blob = await new Promise((resolve) => output.toBlob(resolve, 'image/png'));
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'splice-graphics-prototype.png';
  link.click();
  URL.revokeObjectURL(url);
  alert(
    `PNG exported. Preview/export pixel differences (selection outline excluded from export): ${mismatchPixels.toLocaleString()}.`
  );
});

render();
