// What the page knows about purchase requests, and small helpers to show them.
import { state, emit, unreadOf } from './state.js';

/** Takes over the order tracker's part of a snapshot from the server. */
export function applyOrders(data) {
  if (!data) return;
  state.staff = data.staff ?? null;
  state.roster = data.roster ?? [];
  state.person = data.person ?? null;
  // Open requests come complete; finished ones opened earlier are kept only if still visible.
  const open = new Map((data.requests ?? []).map((r) => [r.id, r]));
  for (const [id, request] of state.requests) {
    if (!open.has(id) && request.closed) open.set(id, request);
  }
  state.requests = open;
}

export function upsertRequest(request) {
  const before = state.requests.get(request.id) ?? null;
  state.requests.set(request.id, request);
  emit('requests');
  return before;
}

export function dropRequest(id) {
  state.requests.delete(id);
  state.channels.delete(`req:${id}`);
  state.feeds.delete(`req:${id}`);
  emit('requests');
}

/** The lists of requests. Everyone has their own; approvers and admins get one for their work. */
export const ORDER_LISTS = [
  { key: 'mine', label: 'Mine', title: 'My requests', icon: 'box', show: () => true },
  { key: 'approve', label: 'To approve', title: 'To approve', icon: 'check', show: () => Boolean(state.staff?.approver) },
  { key: 'buy', label: 'To order', title: 'To order', icon: 'bag', show: () => Boolean(state.staff?.admin) },
];

/** The admin's pages beside the lists. */
export const ADMIN_PAGES = [
  { key: 'spending', title: 'Spending', icon: 'chart' },
  { key: 'log', title: 'Log', icon: 'list' },
  { key: 'team', title: 'Approvers and admins', icon: 'users' },
];

const isAdmin = () => Boolean(state.staff?.admin);

/** Every Orders page this device may open. */
export const orderPages = () => [...ORDER_LISTS, ...ADMIN_PAGES.map((page) => ({ ...page, show: isAdmin }))];

/** The list a role works from: admins order, approvers approve, everyone else follows their own. */
export function defaultList() {
  if (state.staff?.admin) return 'buy';
  if (state.staff?.approver) return 'approve';
  return 'mine';
}

/** The list last looked at, if this device may still use it. */
export function currentList() {
  const list = ORDER_LISTS.find((l) => l.key === state.ordersList);
  return list?.show() ? list.key : defaultList();
}

/** How many requests in a list wait for this device. */
export function listCount(key) {
  const list = [...state.requests.values()];
  if (key === 'mine') return list.filter((r) => r.roles.owner && (needsMe(r) || unreadOf(`req:${r.id}`))).length;
  if (key === 'approve') return list.filter((r) => r.roles.approver && r.status === 'pending').length;
  if (key === 'buy') return list.filter((r) => r.roles.admin && (r.status === 'approved' || r.status === 'problem')).length;
  return 0;
}

/** Is the next step on this request this device's to take? */
export function needsMe(request) {
  const { actions, roles, status } = request;
  if (actions.some((a) => a === 'approve' || a === 'order' || a === 'confirm' || a === 'reorder')) return true;
  return status === 'changes' && roles.owner;
}

/** The count on the Orders entry: steps waiting for this device, plus unread comments. */
export function ordersBadge() {
  let count = 0;
  for (const request of state.requests.values()) {
    if (needsMe(request)) count++;
    else if (unreadOf(`req:${request.id}`)) count++;
  }
  return count;
}

const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function money(value) {
  if (value === null || value === undefined) return '';
  return `${state.app.currency ?? ''}${amount.format(value)}`;
}

export function quantityText(request) {
  const q = amount.format(request.quantity);
  return request.unit ? `${q} ${request.unit}` : request.quantity === 1 ? '1 item' : `${q} items`;
}

const dateOnly = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** "12 Jan 2027" from "2027-01-12". */
export function formatDate(text) {
  if (!text) return '';
  const [y, m, d] = text.split('-').map(Number);
  return dateOnly.format(new Date(y, m - 1, d));
}

/** Colour group of a status, for its label. */
export function tone(status) {
  switch (status) {
    case 'pending':
    case 'changes':
      return 'wait';
    case 'approved':
    case 'ordered':
    case 'shipped':
      return 'go';
    case 'arrived':
    case 'received':
      return 'done';
    case 'problem':
    case 'rejected':
      return 'bad';
    default:
      return 'off';
  }
}

/** The milestones shown as a progress line, with how far the request got. */
export function milestones(request) {
  const names = ['Requested', 'Approved', request.kind === 'market' ? 'Bought' : 'Ordered'];
  if (request.kind === 'online') names.push('Shipped');
  names.push('Arrived', 'Received');
  const index = {
    pending: 0,
    changes: 0,
    rejected: 0,
    approved: 1,
    ordered: 2,
    shipped: 3,
    arrived: names.indexOf('Arrived'),
    problem: names.indexOf('Arrived'),
    received: names.length - 1,
  };
  let reached = index[request.status];
  if (request.status === 'on_hold') reached = index[request.hold?.from] ?? 1;
  if (request.status === 'cancelled') reached = request.purchase ? 2 : request.approvedAt ? 1 : 0;
  return { names, reached: reached ?? 0 };
}

/** How far a request got and whether it is stuck, for the progress line on its card and in the lists. */
export function progressOf(request) {
  return {
    ...milestones(request),
    finished: request.status === 'received',
    stopped: request.status === 'rejected' || request.status === 'cancelled',
    trouble: request.status === 'problem' || request.status === 'on_hold',
  };
}

/** Steps people take, as button labels. */
export const ACTION_LABELS = {
  edit: 'Edit',
  withdraw: 'Withdraw',
  approve: 'Approve',
  reject: 'Reject',
  'ask-changes': 'Ask for changes',
  order: 'Mark as ordered',
  ship: 'Mark as shipped',
  arrive: 'Mark as arrived',
  handover: 'Mark as handed over',
  confirm: 'I received it',
  problem: 'Report a problem',
  reorder: 'Order again',
  hold: 'Put on hold',
  resume: 'Resume',
  cancel: 'Cancel request',
  'edit-purchase': 'Edit order details',
  move: 'Move to another person',
};

/** The step that matters most for this device, shown as the main button. */
export function mainAction(request) {
  const order = ['approve', 'order', 'ship', 'arrive', 'confirm', 'reorder', 'resume', 'edit'];
  if (request.status === 'changes') return request.actions.includes('edit') ? 'edit' : null;
  if (request.status === 'problem') return request.actions.includes('reorder') ? 'reorder' : null;
  return order.find((a) => request.actions.includes(a)) ?? null;
}
