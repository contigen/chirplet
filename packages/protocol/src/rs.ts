/**
 * Zero-dependency Reed-Solomon RS(109, 93) encoder and decoder over GF(2^8)
 * Primitive polynomial: 0x11D (x^8 + x^4 + x^3 + x^2 + 1), generator alpha = 2,
 * first consecutive root (FCR) = 0, NSYM = 16 parity symbols (corrects up to t = 8 byte errors).
 */

export const RS_DATA_LEN = 93;
export const RS_NSYM = 16;
export const RS_CODEWORD_LEN = RS_DATA_LEN + RS_NSYM; // 109
export const RS_MAX_ERRORS = RS_NSYM / 2; // 8

const GF_POLY = 0x11d;
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

// Precompute GF(2^8) exp/log lookup tables
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= GF_POLY;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfDiv(a: number, b: number): number {
  if (b === 0) throw new Error("GF(2^8) division by zero");
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a] + 255 - GF_LOG[b]) % 255];
}

function gfPolyMul(p: Uint8Array, q: Uint8Array): Uint8Array {
  const r = new Uint8Array(p.length + q.length - 1);
  for (let j = 0; j < q.length; j++) {
    for (let i = 0; i < p.length; i++) {
      r[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return r;
}

// Generator polynomial g(x) = prod_{i=0}^{NSYM-1} (x - alpha^i), stored MSB-first
const RS_GEN_POLY: Uint8Array = (() => {
  let g: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < RS_NSYM; i++) {
    g = gfPolyMul(g, new Uint8Array([1, GF_EXP[i]]));
  }
  return g;
})();

export class RsUncorrectableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RsUncorrectableError";
  }
}

export interface RsDecodeResult {
  data: Uint8Array;
  correctedBytes: number;
  errorPositions: number[];
}

/**
 * Systematic RS(109, 93) encoder: takes 93 data bytes, returns 109 bytes (93 data + 16 parity).
 */
export function rsEncode(data: Uint8Array): Uint8Array {
  if (data.length !== RS_DATA_LEN) {
    throw new Error(`rsEncode expects ${RS_DATA_LEN} data bytes, got ${data.length}`);
  }

  const out = new Uint8Array(RS_CODEWORD_LEN);
  out.set(data, 0);

  // Polynomial long division: remainder of data(x) * x^16 mod g(x)
  const work = new Uint8Array(RS_CODEWORD_LEN);
  work.set(data, 0);

  for (let i = 0; i < RS_DATA_LEN; i++) {
    const coef = work[i];
    if (coef !== 0) {
      for (let j = 1; j < RS_GEN_POLY.length; j++) {
        work[i + j] ^= gfMul(RS_GEN_POLY[j], coef);
      }
    }
  }

  out.set(work.subarray(RS_DATA_LEN), RS_DATA_LEN);
  return out;
}

function computeSyndromes(codeword: Uint8Array): Uint8Array {
  const syn = new Uint8Array(RS_NSYM);
  for (let i = 0; i < RS_NSYM; i++) {
    const alphaI = GF_EXP[i];
    let s = 0;
    for (let j = 0; j < codeword.length; j++) {
      s = gfMul(s, alphaI) ^ codeword[j];
    }
    syn[i] = s;
  }
  return syn;
}

function hasNonZeroSyndrome(syn: Uint8Array): boolean {
  for (let i = 0; i < syn.length; i++) {
    if (syn[i] !== 0) return true;
  }
  return false;
}

/**
 * Decodes a 109-byte RS(109, 93) codeword, correcting up to 8 arbitrary byte errors.
 * Uses Berlekamp-Massey for error locator, Chien search for error positions, and Forney
 * for error magnitudes, followed by full syndrome re-verification.
 */
export function rsDecode(codeword: Uint8Array): RsDecodeResult {
  if (codeword.length !== RS_CODEWORD_LEN) {
    throw new RsUncorrectableError(
      `rsDecode expects ${RS_CODEWORD_LEN} bytes, got ${codeword.length}`
    );
  }

  const syn = computeSyndromes(codeword);
  if (!hasNonZeroSyndrome(syn)) {
    return {
      data: codeword.slice(0, RS_DATA_LEN),
      correctedBytes: 0,
      errorPositions: [],
    };
  }

  // 1. Berlekamp-Massey algorithm -> error locator polynomial Lambda(x) in ascending powers
  let C = new Uint8Array([1]);
  let B = new Uint8Array([1]);
  let L = 0;
  let m = 1;
  let b = 1;

  for (let n = 0; n < RS_NSYM; n++) {
    let d = syn[n];
    for (let i = 1; i <= L; i++) {
      if (i < C.length) {
        d ^= gfMul(C[i], syn[n - i]);
      }
    }

    if (d === 0) {
      m++;
    } else {
      const T = C.slice();
      const factor = gfDiv(d, b);
      const needed = B.length + m;
      if (needed > C.length) {
        const grown = new Uint8Array(needed);
        grown.set(C, 0);
        C = grown;
      }
      for (let i = 0; i < B.length; i++) {
        C[i + m] ^= gfMul(factor, B[i]);
      }
      if (2 * L <= n) {
        L = n + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }

  if (L === 0 || L > RS_MAX_ERRORS) {
    throw new RsUncorrectableError(
      `Too many byte errors to correct (locator degree ${L} > ${RS_MAX_ERRORS})`
    );
  }

  // Trim trailing zeros from Lambda(x)
  let deg = C.length - 1;
  while (deg > 0 && C[deg] === 0) deg--;
  const lambda = C.subarray(0, deg + 1);
  if (deg !== L) {
    throw new RsUncorrectableError("Error locator degree mismatch");
  }

  // 2. Chien search across all 109 codeword positions
  const errorPositions: number[] = [];
  const n = codeword.length;
  for (let j = 0; j < n; j++) {
    const power = n - 1 - j;
    const xInv = GF_EXP[(255 - power) % 255];
    let evalVal = 0;
    let xPow = 1;
    for (let i = 0; i < lambda.length; i++) {
      evalVal ^= gfMul(lambda[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    if (evalVal === 0) {
      errorPositions.push(j);
    }
  }

  if (errorPositions.length !== L) {
    throw new RsUncorrectableError(
      `Chien search found ${errorPositions.length} roots, expected ${L}`
    );
  }

  // 3. Error evaluator Omega(x) = (S(x) * Lambda(x)) mod x^NSYM (ascending powers)
  const omega = new Uint8Array(RS_NSYM);
  for (let i = 0; i < RS_NSYM; i++) {
    let acc = 0;
    for (let j = 0; j < lambda.length && j <= i; j++) {
      acc ^= gfMul(syn[i - j], lambda[j]);
    }
    omega[i] = acc;
  }

  // Formal derivative Lambda'(x) in GF(2^8): odd terms shifted down by 1
  const lambdaPrime = new Uint8Array(Math.max(1, lambda.length - 1));
  for (let i = 1; i < lambda.length; i += 2) {
    lambdaPrime[i - 1] = lambda[i];
  }

  // 4. Forney algorithm -> compute error magnitudes and heal bytes
  const corrected = codeword.slice();
  for (const pos of errorPositions) {
    const power = n - 1 - pos;
    const xk = GF_EXP[power % 255];
    const xInv = GF_EXP[(255 - power) % 255];

    let num = 0;
    let xp = 1;
    for (let i = 0; i < omega.length; i++) {
      num ^= gfMul(omega[i], xp);
      xp = gfMul(xp, xInv);
    }

    let den = 0;
    xp = 1;
    for (let i = 0; i < lambdaPrime.length; i++) {
      den ^= gfMul(lambdaPrime[i], xp);
      xp = gfMul(xp, xInv);
    }

    if (den === 0) {
      throw new RsUncorrectableError("Forney denominator is zero");
    }

    const magnitude = gfDiv(gfMul(xk, num), den);
    corrected[pos] ^= magnitude;
  }

  // 5. Final syndrome verification to guarantee zero silent miscorrections
  const verifySyn = computeSyndromes(corrected);
  if (hasNonZeroSyndrome(verifySyn)) {
    throw new RsUncorrectableError("Codeword failed post-correction syndrome verification");
  }

  return {
    data: corrected.slice(0, RS_DATA_LEN),
    correctedBytes: errorPositions.length,
    errorPositions,
  };
}
