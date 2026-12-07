export const MAX_TOKEN_AMOUNT = (1n << 64n) - 1n

/** Convert a user-entered decimal amount without floating-point rounding. */
export function parseMintAmount(value: string, decimals: number): bigint {
  const text = value.trim()
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    throw new Error('Enter a positive amount using numbers and a decimal point.')
  }
  const [whole, fraction = ''] = text.split('.')
  if (fraction.length > decimals) {
    throw new Error(`This token supports up to ${decimals} decimal places.`)
  }
  const amount = BigInt(whole) * 10n ** BigInt(decimals)
    + BigInt(fraction.padEnd(decimals, '0') || '0')
  if (amount <= 0n) throw new Error('Enter an amount greater than zero.')
  if (amount > MAX_TOKEN_AMOUNT) throw new Error('This amount exceeds the token minting limit.')
  return amount
}

export function formatMintAmount(amount: bigint, decimals: number): string {
  if (!decimals) return amount.toLocaleString('en-US')
  const scale = 10n ** BigInt(decimals)
  const fraction = (amount % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${(amount / scale).toLocaleString('en-US')}${fraction ? `.${fraction}` : ''}`
}
