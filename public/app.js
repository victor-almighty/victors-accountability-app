const form = document.getElementById('signupForm');
const resultEl = document.getElementById('result');

const signupPhoneInput = document.getElementById('signupPhone');
const tabSignup = document.getElementById('tabSignup');
const tabSimulator = document.getElementById('tabSimulator');
const viewSignup = document.getElementById('viewSignup');
const viewSimulator = document.getElementById('viewSimulator');

const fromPhoneEl = document.getElementById('fromPhone');
const messageInputEl = document.getElementById('messageInput');
const chatEl = document.getElementById('chat');
const statusEl = document.getElementById('status');

const initialVictorMessage =
  "Hey, I'm Victor. I help you stay accountable to the things that matter most. We keep it simple. Three goals a day. So I can address you properly, what's your name? Example: John Doe";

function normalizeUsPhoneToE164(input) {
  const digits = String(input || '').replace(/\D/g, '');

  if (digits.length < 10) {
    return { error: 'Please enter at least 10 digits.' };
  }

  if (digits.length > 11) {
    return { error: 'Please enter a valid US phone number (10 digits, or 11 starting with 1).' };
  }

  if (digits.length === 11 && !digits.startsWith('1')) {
    return { error: '11-digit numbers must start with 1.' };
  }

  const normalizedTen = digits.length === 10 ? digits : digits.slice(1);
  return { value: `+1${normalizedTen}` };
}

function formatUsPhoneInput(input) {
  const allDigits = String(input || '').replace(/\D/g, '');
  const digits = allDigits.length === 11 && allDigits.startsWith('1') ? allDigits.slice(1, 11) : allDigits.slice(0, 10);

  if (digits.length <= 3) return digits.length ? `(${digits}` : '';
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function setActiveView(view) {
  const showSimulator = view === 'simulator';
  viewSignup.classList.toggle('hidden', showSimulator);
  viewSimulator.classList.toggle('hidden', !showSimulator);
  tabSignup.classList.toggle('active', !showSimulator);
  tabSimulator.classList.toggle('active', showSimulator);
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (_) {
    return '';
  }
}

function appendBubble(side, text, meta = '') {
  if (!chatEl) return;
  const row = document.createElement('div');
  row.className = `row ${side}`;

  const wrap = document.createElement('div');
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;
  wrap.appendChild(bubble);

  if (meta) {
    const metaEl = document.createElement('div');
    metaEl.className = 'meta';
    metaEl.textContent = meta;
    wrap.appendChild(metaEl);
  }

  row.appendChild(wrap);
  chatEl.appendChild(row);
  chatEl.scrollTop = chatEl.scrollHeight;
}

function clearChat() {
  if (chatEl) chatEl.innerHTML = '';
}

async function loadHistory() {
  const normalized = normalizeUsPhoneToE164(fromPhoneEl.value);
  if (normalized.error) {
    statusEl.textContent = 'Enter a valid US phone number.';
    return;
  }

  const response = await fetch(`/api/dev/messages?phone=${encodeURIComponent(normalized.value)}`);
  const data = await response.json();

  if (!response.ok) {
    statusEl.textContent = data.error || 'Failed to load history.';
    return;
  }

  clearChat();
  if (!data.user) {
    statusEl.textContent = 'No user yet for this phone. Click Start / Reset User.';
    return;
  }

  for (const m of data.timeline || []) {
    const side = m.side === 'victor' ? 'victor' : 'user';
    const label = side === 'victor' ? 'Victor' : 'You';
    appendBubble(side, m.body, `${label} • ${formatTime(m.at)}`);
  }

  statusEl.textContent = `Loaded ${data.timeline?.length || 0} messages. Current step: ${data.user.step}`;
}

async function startOrResetUser() {
  const normalized = normalizeUsPhoneToE164(fromPhoneEl.value);
  if (normalized.error) {
    statusEl.textContent = 'Enter a valid US phone number.';
    return;
  }

  const response = await fetch('/api/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: normalized.value, consent: true })
  });
  const data = await response.json();

  if (!response.ok) {
    statusEl.textContent = data.error || 'Failed to start user.';
    return;
  }

  clearChat();
  appendBubble('victor', initialVictorMessage, 'Victor • now');
  statusEl.textContent = 'User initialized. Continue chatting below.';
}

async function clearAndResetUser() {
  const normalized = normalizeUsPhoneToE164(fromPhoneEl.value);
  if (normalized.error) {
    statusEl.textContent = 'Enter a valid US phone number before resetting.';
    return;
  }

  clearChat();

  const response = await fetch('/api/dev/reset-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: normalized.value })
  });
  const data = await response.json();

  if (!response.ok) {
    statusEl.textContent = data.error || 'Reset failed.';
    return;
  }

  appendBubble('victor', initialVictorMessage, 'Victor • now');
  statusEl.textContent = 'Conversation reset. User is back at the first onboarding step.';
}

async function sendUserMessage() {
  const normalized = normalizeUsPhoneToE164(fromPhoneEl.value);
  const body = messageInputEl.value.trim();

  if (normalized.error) {
    statusEl.textContent = 'Enter a valid US phone number.';
    return;
  }
  if (!body) return;

  appendBubble('user', body, 'You • now');
  messageInputEl.value = '';

  const response = await fetch('/api/dev/simulate-sms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: normalized.value, body })
  });
  const data = await response.json();

  if (!response.ok) {
    appendBubble('victor', data.error || 'Simulation failed.', 'Victor • now');
    statusEl.textContent = 'Send failed.';
    return;
  }

  appendBubble('victor', data.reply, 'Victor • now');

  if (Array.isArray(data.generatedSteps) && data.generatedSteps.length) {
    for (const step of data.generatedSteps) {
      appendBubble('victor', step, 'Victor • generated step');
    }
  }

  await loadHistory();
}

async function trigger(type) {
  const normalized = normalizeUsPhoneToE164(fromPhoneEl.value);
  if (normalized.error) {
    statusEl.textContent = 'Enter a valid US phone number.';
    return;
  }

  const response = await fetch('/api/dev/trigger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: normalized.value, type })
  });
  const data = await response.json();

  if (!response.ok) {
    statusEl.textContent = data.error || 'Trigger failed.';
    return;
  }

  appendBubble('victor', data.reply, 'Victor • trigger');
  await loadHistory();
}

if (signupPhoneInput) {
  signupPhoneInput.addEventListener('input', () => {
    signupPhoneInput.value = formatUsPhoneInput(signupPhoneInput.value);
  });
}
if (fromPhoneEl) {
  fromPhoneEl.addEventListener('input', () => {
    fromPhoneEl.value = formatUsPhoneInput(fromPhoneEl.value);
  });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  const formData = new FormData(form);
  const normalizedPhone = normalizeUsPhoneToE164(formData.get('phone'));
  if (normalizedPhone.error) {
    resultEl.style.display = 'block';
    resultEl.innerHTML = `<strong>Error:</strong> ${normalizedPhone.error}`;
    return;
  }

  const payload = {
    phone: normalizedPhone.value,
    consent: formData.get('consent') === 'on'
  };

  try {
    const response = await fetch('/api/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || 'Signup failed');
    }

    form.style.display = 'none';
    resultEl.style.display = 'block';
    resultEl.textContent = "You're in ✅ Check your phone — Victor is texting you now.";
  } catch (error) {
    resultEl.style.display = 'block';
    resultEl.innerHTML = `<strong>Error:</strong> ${error.message}`;
  }
});

(async () => {
  setActiveView('signup');

  let simulatorEnabled = false;
  try {
    const response = await fetch('/api/dev/simulator-status');
    const data = await response.json();
    simulatorEnabled = response.ok && Boolean(data.enabled);
  } catch (_) {
    simulatorEnabled = false;
  }

  if (simulatorEnabled) {
    tabSimulator.style.display = 'inline-block';
    tabSignup.addEventListener('click', () => setActiveView('signup'));
    tabSimulator.addEventListener('click', () => setActiveView('simulator'));

    document.getElementById('startBtn').addEventListener('click', startOrResetUser);
    document.getElementById('loadBtn').addEventListener('click', loadHistory);
    document.getElementById('clearBtn').addEventListener('click', clearAndResetUser);
    document.getElementById('sendBtn').addEventListener('click', sendUserMessage);
    document.getElementById('triggerMorning').addEventListener('click', () => trigger('morning'));
    document.getElementById('triggerMidday').addEventListener('click', () => trigger('midday'));
    document.getElementById('triggerEvening').addEventListener('click', () => trigger('evening'));

    messageInputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        sendUserMessage();
      }
    });
  } else {
    tabSimulator.remove();
    viewSimulator.remove();
  }
})();
