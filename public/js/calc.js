// The Calculator, and the arithmetic behind it, which search uses as well.
import { h, icon } from './ui.js';
import { openWindow } from './wm.js';

/** Work out "2 + 3 × 4". Throws if it isn't a sum. 200 + 10% is 220, as on a pocket calculator. */
export function evaluate(text) {
  const s = text.replace(/\s|,(?=\d{3})/g, '').replace(/[×*]/g, '*').replace(/[÷/]/g, '/').replace(/[−–]/g, '-').replace(/pi/gi, 'π');
  let i = 0;
  const fail = () => { throw new Error('Not a sum'); };
  const eat = (c) => (s[i] === c ? !!++i : false);
  // Each step returns [value, whether it was a bare percentage].
  function sum() {
    let [a, p] = product();
    for (;;) {
      const sign = eat('+') ? 1 : eat('-') ? -1 : 0;
      if (!sign) return [a, p];
      const [b, percent] = product();
      a += sign * (percent ? a * b : b);
      p = false;
    }
  }
  function product() {
    let [a, p] = signed();
    for (;;) {
      if (eat('*')) a *= signed()[0];
      else if (eat('/')) a /= signed()[0];
      else if (s[i] === '(' || s[i] === 'π' || s[i] === '√') a *= power()[0]; // 2π, 3(4 + 1)
      else return [a, p];
      p = false;
    }
  }
  function signed() {
    if (eat('-')) { const [v, p] = signed(); return [-v, p]; }
    return eat('+') ? signed() : power();
  }
  function power() {
    const [a, p] = percent();
    return eat('^') ? [a ** signed()[0], false] : [a, p];
  }
  function percent() {
    let v = single(), p = false;
    while (eat('%')) { v /= 100; p = true; }
    return [v, p];
  }
  function single() {
    if (eat('(')) {
      const [v] = sum();
      if (!eat(')') && i < s.length) fail(); // a missing last bracket is fine
      return v;
    }
    if (eat('π')) return Math.PI;
    if (eat('√')) return Math.sqrt(signed()[0]);
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (!m) fail();
    i += m[0].length;
    return Number(m[0]);
  }
  const [v] = sum();
  if (i < s.length) fail();
  return Number(v.toPrecision(12)); // so 0.1 + 0.2 is 0.3
}
/** The result as text, or null. */
export function answer(text) {
  try {
    const v = evaluate(text);
    return Number.isFinite(v) ? String(v) : Number.isNaN(v) ? 'Not a number' : 'Can’t divide by zero';
  } catch {
    return null;
  }
}

let win = null;
export function openCalculator() {
  if (win) return win.focus();
  const past = h('div.calc-past', { 'aria-label': 'Earlier results' });
  // The on-screen keys are enough on a phone, so its keyboard stays away.
  const input = h('input.calc-input', { 'aria-label': 'Sum', inputMode: 'none', autocomplete: 'off', spellcheck: false, placeholder: '0', 'data-autofocus': '' });
  const live = h('output.calc-live', {});
  let done = false; // showing a result: a digit starts over, an operator goes on
  const paint = () => {
    const a = answer(input.value);
    live.textContent = !done && a !== null && a !== input.value.trim() ? `= ${a}` : '';
    input.scrollLeft = input.scrollWidth;
  };
  const type = (c) => {
    if (done && /[\d.(√π]/.test(c)) input.value = '';
    done = false;
    input.setRangeText(c, input.selectionStart, input.selectionEnd, 'end');
    paint();
  };
  const equals = () => {
    const a = answer(input.value);
    if (!input.value.trim() || done) return;
    if (a === null) return void (live.textContent = 'That isn’t complete');
    if (!/^-?[\d.e+-]+$/.test(a)) return void (live.textContent = a);
    const sum = input.value.trim();
    past.append(h('button', { type: 'button', title: 'Use this result', onclick: () => { type(a); input.focus(); } }, h('small', {}, `${sum} =`), a));
    if (past.children.length > 50) past.firstChild.remove();
    past.scrollTop = past.scrollHeight;
    input.value = a;
    done = true;
    paint();
  };
  const clear = () => { input.value = ''; done = false; paint(); };
  const back = () => {
    done = false;
    if (input.selectionStart === input.selectionEnd) input.setSelectionRange(Math.max(0, input.selectionStart - 1), input.selectionStart);
    input.setRangeText('', input.selectionStart, input.selectionEnd, 'end');
    paint();
  };
  const KEYS = [['C', clear, 'Clear'], ['(', '('], [')', ')'], ['÷', '÷', 'Divide'], ['√', '√', 'Square root'], ['7', '7'], ['8', '8'], ['9', '9'], ['×', '×', 'Times'], ['^', '^', 'To the power of'],
    ['4', '4'], ['5', '5'], ['6', '6'], ['−', '−', 'Minus'], ['%', '%', 'Percent'], ['1', '1'], ['2', '2'], ['3', '3'], ['+', '+', 'Plus'], ['π', 'π', 'Pi'], ['0', '0'], ['.', '.', 'Point'], ['⌫', back, 'Delete'], ['=', equals, 'Equals']];
  const keys = h('div.calc-keys', {}, KEYS.map(([label, act, name]) => h('button', {
    type: 'button', 'aria-label': name ?? label, className: label === '=' ? 'primary wide' : /[\d.]/.test(label) ? 'digit' : '',
    onpointerdown: (e) => e.preventDefault(), // keep the cursor where it is
    onclick: () => (typeof act === 'string' ? type(act) : act()),
  }, label)));
  input.addEventListener('input', () => { done = false; paint(); });
  input.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const swap = { '*': '×', '/': '÷', '-': '−', x: '×' }[e.key] ?? e.key;
    if (e.key === 'Enter' || e.key === '=') equals();
    else if (e.key === 'Escape') clear();
    else if (/^[\d.,()+×÷−%^√π]$/.test(swap)) type(swap === ',' ? '.' : swap);
    else if (e.key.length === 1) { /* letters have no place here */ }
    else return;
    e.preventDefault();
  });
  win = openWindow({ title: 'Calculator', app: 'calculator', width: 330, height: 470, content: h('div.calc', {}, past, input, live, keys), onClose: () => { win = null; } });
}
