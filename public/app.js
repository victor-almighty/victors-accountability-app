const form = document.getElementById('signupForm');
const resultEl = document.getElementById('result');
const phoneInput = document.getElementById('phone');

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

if (phoneInput) {
  phoneInput.addEventListener('input', () => {
    phoneInput.value = formatUsPhoneInput(phoneInput.value);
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
    resultEl.textContent = 'You\'re in ✅ Check your phone — Victor is texting you now.';
  } catch (error) {
    resultEl.style.display = 'block';
    resultEl.innerHTML = `<strong>Error:</strong> ${error.message}`;
  }
});
