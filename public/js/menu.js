// Small menus: a popup next to its button on computers, a sheet from the bottom on phones.
import { h, isNarrow } from './util.js';
import { icon } from './icons.js';

let current = null; // the open menu's close function

/**
 * Opens a menu under (or above) `anchor`.
 *
 * Items, in order:
 *   { label, icon?, lead?, badge?, hint?, danger?, current?, disabled?, onSelect }  a choice
 *   '-'                                                                     a dividing line
 *   { group: 'Admin', action? }                                             a small heading
 *   { node }                                                                anything else; clicks in it keep the menu open
 * Falsy items are skipped, so lists can use `condition && item`.
 */
export function openMenu(anchor, items, { label = '', head = null, align = 'start' } = {}) {
  closeMenu();
  const sheet = isNarrow();
  const menu = h(`div.menu${sheet ? '.sheet' : ''}`, { role: 'menu', 'aria-label': label, tabindex: '-1' });
  if (sheet) menu.append(h('div.sheet-grip', { 'aria-hidden': 'true' }));
  if (head) menu.append(h('div.menu-head', head));

  for (const item of items) {
    if (!item) continue;
    if (item === '-') {
      menu.append(h('div.menu-sep', { role: 'separator' }));
    } else if (item.group) {
      menu.append(
        h(
          'div.menu-group',
          h('span', item.group),
          item.action
            ? h(
                'button.icon-btn.small',
                { type: 'button', 'aria-label': item.action.label, title: item.action.label, onclick: () => choose(item.action.onSelect) },
                icon(item.action.icon),
              )
            : null,
        ),
      );
    } else if (item.node) {
      menu.append(item.node);
    } else {
      menu.append(
        h(
          `button.menu-item${item.danger ? '.danger' : ''}${item.current ? '.current' : ''}`,
          {
            type: 'button',
            role: 'menuitem',
            disabled: item.disabled,
            'aria-current': item.current ? 'page' : null,
            onclick: () => choose(item.onSelect),
          },
          item.lead ?? (item.icon ? icon(item.icon) : null),
          h('span.menu-label', item.label),
          item.hint ? h('small.menu-hint', item.hint) : null,
          item.badge ? h('span.badge', String(item.badge)) : null,
        ),
      );
    }
  }

  const scrim = h(`div.menu-scrim${sheet ? '.dim' : ''}`, { onclick: () => close() });
  const returnFocus = document.activeElement;
  document.body.append(scrim, menu);
  anchor?.setAttribute('aria-expanded', 'true');
  if (!sheet) place(menu, anchor, align);

  function close() {
    if (current !== close) return;
    current = null;
    scrim.remove();
    menu.remove();
    anchor?.removeAttribute('aria-expanded');
    window.removeEventListener('resize', close);
    if (menu.contains(document.activeElement) || document.activeElement === document.body) {
      (returnFocus instanceof HTMLElement ? returnFocus : anchor)?.focus({ preventScroll: true });
    }
  }

  function choose(action) {
    close();
    action?.();
  }

  menu.addEventListener('keydown', (event) => {
    const choices = [...menu.querySelectorAll('button:not(:disabled)')];
    const at = choices.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      choices[(at + step + choices.length) % choices.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      choices[event.key === 'Home' ? 0 : choices.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  });
  window.addEventListener('resize', close);
  current = close;
  (menu.querySelector('.menu-item:not(:disabled)') ?? menu).focus({ preventScroll: true });
  return { close, menu };
}

export function closeMenu() {
  current?.();
}

/** Puts the popup beside its button, inside the window, preferring below. */
function place(menu, anchor, align) {
  const gap = 6;
  const edge = 8;
  const box = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  let left = align === 'end' ? box.right - width : box.left;
  left = Math.min(Math.max(edge, left), window.innerWidth - width - edge);
  const below = box.bottom + gap;
  const above = box.top - gap - height;
  let top = below + height <= window.innerHeight - edge || above < edge ? below : above;
  top = Math.min(Math.max(edge, top), window.innerHeight - height - edge);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.maxHeight = `${window.innerHeight - edge * 2}px`;
}

/** A row of choices of which one is picked, for use inside a menu (`{ node }`). */
export function choiceRow(options, value, onPick, label) {
  const row = h('div.menu-choices', { role: 'group', 'aria-label': label });
  const draw = (picked) =>
    row.replaceChildren(
      ...options.map(([key, text]) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(key === picked),
            onclick: () => {
              onPick(key);
              draw(key);
            },
          },
          text,
        ),
      ),
    );
  draw(value);
  return row;
}
