/**
 * Strict Indian Address, Pincode, Phone (+91), and Patron Validation Utilities
 * Shared across React storefront/CRM forms and Express backend API endpoints.
 */

export const INDIAN_STATES_AND_UTS = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry'
] as const;

const STATE_ALIASES: Record<string, string> = {
  'new delhi': 'Delhi',
  'nct of delhi': 'Delhi',
  'delhi ncr': 'Delhi',
  'orissa': 'Odisha',
  'pondicherry': 'Puducherry',
  'uttaranchal': 'Uttarakhand',
  'andaman & nicobar islands': 'Andaman and Nicobar Islands',
  'jammu & kashmir': 'Jammu and Kashmir',
  'dadra & nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman & diu': 'Dadra and Nagar Haveli and Daman and Diu'
};

export const INDIAN_PHONE_REGEX = /^\+91[6-9]\d{9}$/;
export const INDIAN_PINCODE_REGEX = /^[1-9][0-9]{5}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeIndianState(raw?: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (STATE_ALIASES[lower]) {
    return STATE_ALIASES[lower];
  }
  const exact = INDIAN_STATES_AND_UTS.find(s => s.toLowerCase() === lower);
  return exact || null;
}

export function validateIndianPhone(raw?: string): {
  valid: boolean;
  compact: string;
  formatted: string;
  error?: string;
} {
  const input = String(raw || '').trim();
  if (!input) {
    return {
      valid: false,
      compact: '',
      formatted: '',
      error: 'Phone number is required (+91 followed by 10 digits).'
    };
  }
  const compact = input.replace(/[\s\-()]+/g, '');
  if (!INDIAN_PHONE_REGEX.test(compact)) {
    return {
      valid: false,
      compact,
      formatted: input,
      error: 'Phone number must start with +91 followed by 10 digits (e.g. +91 98201 12345).'
    };
  }
  const digits = compact.slice(3);
  return {
    valid: true,
    compact,
    formatted: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`
  };
}

/**
 * Helper for controlled React phone inputs that keeps a clean +91 prefix
 */
export function coerceIndianPhoneInput(raw: string): string {
  const stripped = raw.replace(/[^\d+]/g, '');
  if (!stripped || stripped === '+' || stripped === '+9') {
    return '+91 ';
  }
  let digits = stripped;
  if (digits.startsWith('+91')) {
    digits = digits.slice(3);
  } else if (digits.startsWith('91') && digits.length > 10) {
    digits = digits.slice(2);
  } else {
    digits = digits.replace(/^\+/, '');
  }
  const clipped = digits.replace(/\D/g, '').slice(0, 10);
  if (!clipped) return '+91 ';
  if (clipped.length <= 5) return `+91 ${clipped}`;
  return `+91 ${clipped.slice(0, 5)} ${clipped.slice(5)}`;
}

export function validateIndianPincode(raw?: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = String(raw || '').replace(/\s+/g, '');
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      error: '6-digit Indian PIN code is required.'
    };
  }
  if (!INDIAN_PINCODE_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Enter a valid 6-digit Indian PIN code (cannot start with 0).'
    };
  }
  return { valid: true, normalized };
}

export function validateEmailAddress(raw?: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = String(raw || '').trim().toLowerCase();
  if (!normalized || !EMAIL_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Please enter a valid email address.'
    };
  }
  return { valid: true, normalized };
}

export const INDIAN_GST_STATE_CODES: Record<string, string> = {
  'Jammu and Kashmir': '01',
  'Himachal Pradesh': '02',
  'Punjab': '03',
  'Chandigarh': '04',
  'Uttarakhand': '05',
  'Haryana': '06',
  'Delhi': '07',
  'Rajasthan': '08',
  'Uttar Pradesh': '09',
  'Bihar': '10',
  'Sikkim': '11',
  'Arunachal Pradesh': '12',
  'Nagaland': '13',
  'Manipur': '14',
  'Mizoram': '15',
  'Tripura': '16',
  'Meghalaya': '17',
  'Assam': '18',
  'West Bengal': '19',
  'Jharkhand': '20',
  'Odisha': '21',
  'Chhattisgarh': '22',
  'Madhya Pradesh': '23',
  'Gujarat': '24',
  'Dadra and Nagar Haveli and Daman and Diu': '26',
  'Maharashtra': '27',
  'Karnataka': '29',
  'Goa': '30',
  'Lakshadweep': '31',
  'Kerala': '32',
  'Tamil Nadu': '33',
  'Puducherry': '34',
  'Andaman and Nicobar Islands': '35',
  'Telangana': '36',
  'Andhra Pradesh': '37',
  'Ladakh': '38'
};

const GST_CODE_TO_STATE: Record<string, string> = {
  ...Object.fromEntries(Object.entries(INDIAN_GST_STATE_CODES).map(([name, code]) => [code, name])),
  '25': 'Dadra and Nagar Haveli and Daman and Diu',
  '28': 'Andhra Pradesh',
  '97': 'Other Territory',
  '99': 'Centre Jurisdiction'
};

export function getGstStateCode(stateName?: string): string {
  const normalized = normalizeIndianState(stateName);
  if (normalized && INDIAN_GST_STATE_CODES[normalized]) {
    return INDIAN_GST_STATE_CODES[normalized];
  }
  return '27';
}

export function getGstStateNameByCode(code?: string): string | null {
  const clean = String(code || '').trim().padStart(2, '0');
  return GST_CODE_TO_STATE[clean] || null;
}

export function formatGstPlaceOfSupply(stateName?: string): string {
  const normalized = normalizeIndianState(stateName) || String(stateName || 'Maharashtra').trim() || 'Maharashtra';
  const code = INDIAN_GST_STATE_CODES[normalized] || '27';
  return `${code}-${normalized}`;
}

export const INDIAN_GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const GSTIN_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Computes the official 15th check digit for a 14-character Indian GSTIN prefix
 * using the GSTN Mod-36 weighted checksum algorithm.
 */
export function computeGstinCheckDigit(first14: string): string | null {
  const clean = String(first14 || '').trim().toUpperCase();
  if (clean.length !== 14) return null;

  let factor = 1;
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = GSTIN_ALPHABET.indexOf(clean[i]);
    if (codePoint < 0) return null;
    const product = codePoint * factor;
    factor = factor === 1 ? 2 : 1;
    total += Math.floor(product / 36) + (product % 36);
  }
  const checkCodePoint = (36 - (total % 36)) % 36;
  return GSTIN_ALPHABET[checkCodePoint] || null;
}

export function validateIndianGstin(raw?: string): {
  valid: boolean;
  normalized: string;
  stateCode?: string;
  stateName?: string;
  error?: string;
} {
  const normalized = String(raw || '').replace(/\s+/g, '').toUpperCase();
  if (!normalized) {
    return { valid: true, normalized: '' };
  }
  if (normalized.length !== 15) {
    return {
      valid: false,
      normalized,
      error: 'GSTIN must be exactly 15 characters (e.g. 27AABCB1234F1Z5).'
    };
  }
  if (!INDIAN_GSTIN_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Invalid GSTIN structure. Expected 2-digit State Code + 10-char PAN + Entity + Z + Checksum.'
    };
  }
  const stateCode = normalized.slice(0, 2);
  const stateName = getGstStateNameByCode(stateCode);
  if (!stateName) {
    return {
      valid: false,
      normalized,
      stateCode,
      error: `Invalid GST state code "${stateCode}" in GSTIN.`
    };
  }
  const expectedCheck = computeGstinCheckDigit(normalized.slice(0, 14));
  if (!expectedCheck || normalized[14] !== expectedCheck) {
    return {
      valid: false,
      normalized,
      stateCode,
      stateName,
      error: 'Invalid GSTIN checksum digit. Please double-check all 15 characters.'
    };
  }
  return {
    valid: true,
    normalized,
    stateCode,
    stateName
  };
}

export interface ShippingAndPatronInput {
  fullName?: string;
  email?: string;
  phone?: string;
  street?: string;
  city?: string;
  state?: string;
  pincode?: string;
  country?: string;
  buyerCompanyName?: string;
  buyerGstin?: string;
}

export function validateIndianCheckoutFields(input: ShippingAndPatronInput): {
  valid: boolean;
  errors: Record<string, string>;
  firstError?: string;
  normalized: {
    fullName: string;
    email: string;
    phone: string;
    street: string;
    city: string;
    state: string;
    pincode: string;
    country: 'India';
    buyerCompanyName?: string;
    buyerGstin?: string;
  };
} {
  const errors: Record<string, string> = {};

  const cleanName = String(input.fullName || '').trim();
  if (cleanName.length < 2) {
    errors.fullName = 'Full name must be at least 2 characters.';
  }

  const emailCheck = validateEmailAddress(input.email);
  if (!emailCheck.valid) {
    errors.email = emailCheck.error!;
  }

  const phoneCheck = validateIndianPhone(input.phone);
  if (!phoneCheck.valid) {
    errors.phone = phoneCheck.error!;
  }

  const cleanStreet = String(input.street || '').trim();
  if (cleanStreet.length < 5) {
    errors.street = 'Street address must be at least 5 characters.';
  }

  const cleanCity = String(input.city || '').trim();
  if (cleanCity.length < 2) {
    errors.city = 'City is required (minimum 2 characters).';
  }

  const normalizedState = normalizeIndianState(input.state);
  if (!normalizedState) {
    errors.state = 'Please select a valid Indian State or Union Territory.';
  }

  const pincodeCheck = validateIndianPincode(input.pincode);
  if (!pincodeCheck.valid) {
    errors.pincode = pincodeCheck.error!;
  }

  const cleanCountry = String(input.country || 'India').trim();
  if (cleanCountry.toLowerCase() !== 'india') {
    errors.country = 'Shipping destination is currently restricted to India only.';
  }

  const cleanCompanyName = String(input.buyerCompanyName || '').trim();
  const gstinCheck = validateIndianGstin(input.buyerGstin);
  if (!gstinCheck.valid) {
    errors.buyerGstin = gstinCheck.error!;
  } else if (gstinCheck.normalized && cleanCompanyName.length < 2) {
    errors.buyerCompanyName = 'Registered company / legal entity name is required when claiming GSTIN credit.';
  }

  const errorKeys = Object.keys(errors);
  return {
    valid: errorKeys.length === 0,
    errors,
    firstError: errorKeys.length > 0 ? errors[errorKeys[0]] : undefined,
    normalized: {
      fullName: cleanName,
      email: emailCheck.normalized,
      phone: phoneCheck.formatted,
      street: cleanStreet,
      city: cleanCity,
      state: normalizedState || String(input.state || '').trim(),
      pincode: pincodeCheck.normalized,
      country: 'India',
      ...(cleanCompanyName ? { buyerCompanyName: cleanCompanyName } : {}),
      ...(gstinCheck.normalized ? { buyerGstin: gstinCheck.normalized } : {})
    }
  };
}
