export const $ = (id) => document.getElementById(id);

export function size(n) {
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let u = -1;
  do { n /= 1000; u++; } while (n >= 999.5 && u < 2);
  return `${n < 9.95 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}

export function time(s) {
  if (s < 1) return 'under 1 s';
  if (s < 90) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${(s / 3600).toFixed(1)} h`;
}

export const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Fills a file table. `action` returns a button for each row. */
export function fileRows(body, files, action) {
  body.replaceChildren(...files.map((f, i) => {
    const tr = document.createElement('tr');
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = name.title = f.name;
    const bytes = document.createElement('td');
    bytes.className = 'num';
    bytes.textContent = size(f.size);
    const last = document.createElement('td');
    last.append(action(f, i));
    tr.append(name, bytes, last);
    return tr;
  }));
}

export function button(text, label, onclick) {
  const b = document.createElement('button');
  b.className = 'btn';
  b.textContent = text;
  b.setAttribute('aria-label', label);
  b.onclick = onclick;
  return b;
}

let lock = null;
let wanted = false;
/** Keeps the screen on while a transfer runs. */
export async function stayAwake(on) {
  wanted = on;
  if (!on) {
    lock?.release().catch(() => {});
    lock = null;
    return;
  }
  try {
    lock = await navigator.wakeLock?.request('screen');
    if (!wanted) stayAwake(false);
  } catch { /* Refused, for example on low battery. The transfer still works. */ }
}
document.addEventListener('visibilitychange', () => {
  if (wanted && document.visibilityState === 'visible') stayAwake(true);
});

/** A row of choices of which one is picked. */
export function segments(box, group, names, picked, onpick) {
  box.append(...names.map((name, i) => {
    const l = document.createElement('label');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = group;
    r.checked = i === picked;
    r.onchange = () => onpick(i);
    l.append(r, name);
    return l;
  }));
}

export function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function copyFrom(button, text) {
  const was = button.textContent;
  await navigator.clipboard.writeText(text);
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = was; }, 1500);
}
