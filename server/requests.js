// The rules of the order tracker: the steps a purchase request goes through,
// who may take each step, and the checks on what people type. Nothing here
// touches storage, so the rules can be read (and tested) on their own.
import { HttpError } from './channels.js';

export const STATUS_LABELS = {
  pending: 'Waiting for approval',
  changes: 'Changes asked',
  rejected: 'Rejected',
  approved: 'Approved, to be ordered',
  ordered: 'Ordered',
  shipped: 'Shipped',
  arrived: 'Arrived at the office',
  received: 'Received',
  problem: 'Problem reported',
  on_hold: 'On hold',
  cancelled: 'Cancelled',
};

/** Finished requests: nothing more is expected to happen to them. */
export const CLOSED = new Set(['rejected', 'received', 'cancelled']);

export function statusLabel(request) {
  if (request.status === 'ordered' && request.kind === 'market') return 'Bought';
  return STATUS_LABELS[request.status] ?? request.status;
}

/**
 * Every step. `who` is the relation the person needs to the request:
 *   owner     the requester (any of their linked devices)
 *   approver  the approver the requester picked, signed in with their PIN
 *   admin     any admin, signed in, once the request has been approved
 * `note` says whether a reason must be given.
 */
export const ACTIONS = {
  withdraw: { who: 'owner', from: ['pending', 'changes'], to: 'cancelled', note: 'optional' },
  approve: { who: 'approver', from: ['pending'], to: 'approved', note: 'optional' },
  reject: { who: 'approver', from: ['pending'], to: 'rejected', note: 'required' },
  'ask-changes': { who: 'approver', from: ['pending'], to: 'changes', note: 'required' },
  order: { who: 'admin', from: ['approved'], to: 'ordered', note: 'optional' },
  ship: { who: 'admin', from: ['ordered'], to: 'shipped', note: 'optional', kinds: ['online'] },
  arrive: { who: 'admin', from: ['ordered', 'shipped', 'problem'], to: 'arrived', note: 'optional' },
  handover: { who: 'admin', from: ['arrived'], to: 'received', note: 'optional' },
  confirm: { who: 'owner', from: ['arrived'], to: 'received', note: 'optional' },
  problem: { who: 'owner', from: ['arrived', 'received'], to: 'problem', note: 'required' },
  reorder: { who: 'admin', from: ['problem'], to: 'approved', note: 'optional' },
  hold: { who: 'admin', from: ['approved', 'ordered', 'shipped'], to: 'on_hold', note: 'required' },
  resume: { who: 'admin', from: ['on_hold'], to: null, note: 'optional' }, // back to where it was
  cancel: {
    who: 'admin',
    from: ['approved', 'ordered', 'shipped', 'arrived', 'problem', 'on_hold'],
    to: 'cancelled',
    note: 'required',
  },
};

/** Changes that are not steps: editing the request, or the order details. */
const EDIT_FROM = ['pending', 'changes'];
const PURCHASE_EDIT_FROM = ['ordered', 'shipped', 'arrived', 'received', 'problem', 'on_hold'];

/**
 * What one person may do with a request right now.
 * @param {{owner: boolean, approver: boolean, admin: boolean}} rel
 */
export function availableActions(rel, request) {
  const out = [];
  if (rel.owner && EDIT_FROM.includes(request.status)) out.push('edit');
  for (const [name, action] of Object.entries(ACTIONS)) {
    if (!rel[action.who]) continue;
    if (!action.from.includes(request.status)) continue;
    if (action.kinds && !action.kinds.includes(request.kind)) continue;
    out.push(name);
  }
  if (rel.admin && request.purchase && PURCHASE_EDIT_FROM.includes(request.status)) out.push('edit-purchase');
  if (rel.admin && !CLOSED.has(request.status)) out.push('move');
  return out;
}

// ----------------------------------------------------------------- checking

const LIMITS = { title: 200, specs: 4000, shop: 200, unit: 20, department: 60, reason: 2000, note: 2000 };

export function cleanLine(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function cleanBlock(value, max) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function cleanUrl(value, label) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, `${label} is not a web address. It should start with https://`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, `${label} must start with http:// or https://`);
  }
  if (text.length > 2000) throw new HttpError(400, `${label} is too long.`);
  return url.href;
}

function cleanDate(value, label) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
    throw new HttpError(400, `${label} is not a date.`);
  }
  return text;
}

function cleanAmount(value, label, { required = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw new HttpError(400, `Enter the ${label}.`);
    return null;
  }
  const number = Number(String(value).replace(/[,\s]/g, ''));
  if (!Number.isFinite(number) || number < 0 || number > 1e12) {
    throw new HttpError(400, `The ${label} must be a number, 0 or more.`);
  }
  return Math.round(number * 100) / 100;
}

/** Checks what a requester typed. Returns the cleaned fields. */
export function cleanRequestFields(body) {
  const kind = body?.kind;
  if (kind !== 'online' && kind !== 'market') {
    throw new HttpError(400, 'Choose whether it is bought online or from a local market.');
  }
  const fields = {
    kind,
    title: cleanLine(body.title, LIMITS.title),
    link: cleanUrl(body.link, 'The product link'),
    specs: cleanBlock(body.specs, LIMITS.specs),
    shop: cleanLine(body.shop, LIMITS.shop),
    quantity: Number(body.quantity ?? 1),
    unit: cleanLine(body.unit, LIMITS.unit),
    department: cleanLine(body.department, LIMITS.department),
    neededBy: cleanDate(body.neededBy, 'The needed-by date'),
    urgent: Boolean(body.urgent),
    reason: cleanBlock(body.reason, LIMITS.reason),
    estPrice: cleanAmount(body.estPrice, 'estimated price'),
  };
  if (kind === 'online' && !fields.link) throw new HttpError(400, 'Paste the link to the product.');
  if (!fields.title) {
    throw new HttpError(400, kind === 'online' ? 'Enter the product name.' : 'Enter what needs to be bought.');
  }
  if (!Number.isFinite(fields.quantity) || fields.quantity <= 0 || fields.quantity > 1e6) {
    throw new HttpError(400, 'The quantity must be more than 0.');
  }
  fields.quantity = Math.round(fields.quantity * 1000) / 1000;
  if (!fields.department) throw new HttpError(400, 'Enter your department.');
  if (kind === 'online') fields.shop = '';
  return fields;
}

/** Checks the details an admin gives for a step. Returns only what that step records. */
export function cleanStepFields(action, request, body) {
  const b = body ?? {};
  switch (action) {
    case 'order':
      if (request.kind === 'online') {
        const vendor = cleanLine(b.vendor, LIMITS.shop);
        if (!vendor) throw new HttpError(400, 'Enter where it was ordered, such as the website or seller.');
        return {
          vendor,
          orderNo: cleanLine(b.orderNo, 100),
          price: cleanAmount(b.price, 'price paid', { required: true }),
          expectedDate: cleanDate(b.expectedDate, 'The expected date'),
          trackingUrl: cleanUrl(b.trackingUrl, 'The tracking link'),
        };
      } else {
        const shop = cleanLine(b.shop, LIMITS.shop);
        if (!shop) throw new HttpError(400, 'Enter the shop it was bought from.');
        return { shop, price: cleanAmount(b.price, 'price paid', { required: true }) };
      }
    case 'ship':
      return {
        trackingUrl: cleanUrl(b.trackingUrl, 'The tracking link'),
        expectedDate: cleanDate(b.expectedDate, 'The expected date'),
      };
    case 'arrive':
      return { location: cleanLine(b.location, 200) };
    case 'edit-purchase': {
      const out = {};
      if ('vendor' in b) out.vendor = cleanLine(b.vendor, LIMITS.shop);
      if ('shop' in b) out.shop = cleanLine(b.shop, LIMITS.shop);
      if ('orderNo' in b) out.orderNo = cleanLine(b.orderNo, 100);
      if ('price' in b) out.price = cleanAmount(b.price, 'price paid', { required: true });
      if ('expectedDate' in b) out.expectedDate = cleanDate(b.expectedDate, 'The expected date');
      if ('trackingUrl' in b) out.trackingUrl = cleanUrl(b.trackingUrl, 'The tracking link');
      if (request.kind === 'online' && 'vendor' in out && !out.vendor) {
        throw new HttpError(400, 'Enter where it was ordered.');
      }
      if (request.kind === 'market' && 'shop' in out && !out.shop) {
        throw new HttpError(400, 'Enter the shop it was bought from.');
      }
      return out;
    }
    default:
      return {};
  }
}

export function cleanNote(action, body) {
  const note = cleanBlock(body?.note, LIMITS.note);
  if (ACTIONS[action]?.note === 'required' && !note) {
    const asks = {
      reject: 'Give a reason for rejecting it.',
      'ask-changes': 'Say what should be changed.',
      problem: 'Describe the problem.',
      hold: 'Say why it is on hold.',
      cancel: 'Give a reason for cancelling it.',
    };
    throw new HttpError(400, asks[action] ?? 'Add a note.');
  }
  return note;
}

/** Field names as people read them, for the change log. */
export const FIELD_LABELS = {
  kind: 'Where to buy',
  title: 'Item',
  link: 'Link',
  specs: 'Details',
  shop: 'Shop',
  quantity: 'Quantity',
  unit: 'Unit',
  department: 'Department',
  neededBy: 'Needed by',
  urgent: 'Urgent',
  reason: 'Reason',
  estPrice: 'Estimated price',
  approverId: 'Approver',
  vendor: 'Ordered from',
  orderNo: 'Order number',
  price: 'Price paid',
  expectedDate: 'Expected',
  trackingUrl: 'Tracking link',
  location: 'Kept at',
  personId: 'Requester',
  status: 'Status',
  picture: 'Picture',
};

/** The fields that differ between two versions, as [{ field, from, to }]. */
export function diff(before, after, fields) {
  const out = [];
  for (const field of fields) {
    const a = before?.[field] ?? null;
    const b = after?.[field] ?? null;
    if (a !== b && !(a === '' && b === null) && !(a === null && b === '')) out.push({ field, from: a, to: b });
  }
  return out;
}
