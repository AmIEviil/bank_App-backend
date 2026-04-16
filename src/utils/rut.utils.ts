export const normalizeRut = (rut: string): string => {
  return rut.toUpperCase().replaceAll(/[^0-9K]/g, '');
};

const computeDv = (body: string): string => {
  let sum = 0;
  let multiplier = 2;

  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }

  const result = 11 - (sum % 11);
  if (result === 11) {
    return '0';
  }

  if (result === 10) {
    return 'K';
  }

  return String(result);
};

export const isValidRut = (rut: string): boolean => {
  const normalized = normalizeRut(rut);
  if (normalized.length < 8) {
    return false;
  }

  const body = normalized.slice(0, -1);
  const dv = normalized.slice(-1);
  if (!/^\d+$/.test(body)) {
    return false;
  }

  return computeDv(body) === dv;
};
