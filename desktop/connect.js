// The app's own page for when Pigeon cannot be reached, or its address is being changed.
'use strict';

const RETRY_SECONDS = 10;
const params = new URLSearchParams(location.search);
const changing = params.has('change');
const $ = (id) => document.getElementById(id);

const EXPLAIN = {
  unreachable:
    'Pigeon runs on one computer in your office. Check that this computer is on the office network, and that the Pigeon computer is switched on. If Pigeon moved, type its new address below.',
  'not-pigeon': 'Something answered at that address, but it is not Pigeon. Check the address with whoever set Pigeon up.',
  address: 'That does not look like an address. It looks like pigeon.local or 192.168.1.20:8080.',
};

let timer = null;
let busy = false;

function stopCountdown() {
  clearInterval(timer);
  timer = null;
  $('countdown').textContent = '';
}

function countdown() {
  stopCountdown();
  let left = RETRY_SECONDS;
  const tick = () => {
    $('countdown').textContent = `Trying again in ${left} s`;
    if (left-- <= 0) {
      stopCountdown();
      attempt($('address').value);
    }
  };
  tick();
  timer = setInterval(tick, 1000);
}

function showChecking(address) {
  $('checking-text').textContent = `Connecting to ${address}…`;
  $('checking').hidden = false;
  $('failed').hidden = true;
}

function showFailed(problem, address) {
  $('checking').hidden = true;
  $('failed').hidden = false;
  $('form').hidden = false;
  $('title').textContent = problem === 'not-pigeon' ? 'That is not Pigeon' : 'Can’t reach Pigeon';
  $('explain').textContent = EXPLAIN[problem] ?? EXPLAIN.unreachable;
  if (address && document.activeElement !== $('address')) $('address').value = address;
  countdown();
}

/** Tries the saved address (null) or the one typed; on success the app opens Pigeon and this page goes away. */
async function attempt(address) {
  if (busy) return;
  busy = true;
  stopCountdown();
  $('connect').disabled = true;
  $('retry').disabled = true;
  $('form-problem').hidden = true;
  showChecking(address ?? $('address').value);
  try {
    const result = await window.pigeonConnect.connect(address);
    if (result.ok) return; // the window now loads Pigeon
    if (changing) {
      $('checking').hidden = true;
      $('form-problem').textContent = EXPLAIN[result.problem] ?? EXPLAIN.unreachable;
      $('form-problem').hidden = false;
    } else {
      showFailed(result.problem, result.address);
    }
  } finally {
    busy = false;
    $('connect').disabled = false;
    $('retry').disabled = false;
  }
}

$('retry').addEventListener('click', () => attempt($('address').value));
$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  attempt($('address').value);
});
$('cancel').addEventListener('click', () => window.pigeonConnect.cancel());
// Typing a new address pauses the automatic retry, so it does not jump away mid-word.
$('address').addEventListener('input', stopCountdown);

(async () => {
  const info = await window.pigeonConnect.info();
  $('address').value = info?.address ?? '';
  if (changing) {
    $('checking').hidden = true;
    $('form').hidden = false;
    $('change-actions').hidden = false;
    $('address').focus();
    $('address').select();
    return;
  }
  if (params.get('problem')) {
    showFailed(params.get('problem'), info?.address);
    return;
  }
  attempt(null);
})();
