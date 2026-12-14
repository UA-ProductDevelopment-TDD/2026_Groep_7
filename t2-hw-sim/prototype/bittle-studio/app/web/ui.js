// Small helpers shared by the page's modules: elements, messages and the server API.

export const $ = selector => document.querySelector(selector);
export const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** h('button', {class, onclick, text}, ...children): one element. */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') element.textContent = value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key in element && key !== 'list') element[key] = value;
    else element.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) element.append(child);
  return element;
}

export function clear(element, ...children) {
  element.replaceChildren(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return element;
}

/** A short message at the bottom of the page; error = red. */
export function toast(message, error = false) {
  const box = $('#toast');
  box.textContent = message;
  box.className = error ? 'toast error' : 'toast';
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { box.hidden = true; }, error ? 7000 : 4000);
}

/** JSON request to the Bittle Studio server; throws an Error with the server's Dutch message. */
export async function api(path, method = 'GET', body) {
  const response = await fetch(path, {
    method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Fout ${response.status}`);
  return data;
}
