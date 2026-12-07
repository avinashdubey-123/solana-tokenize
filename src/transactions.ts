import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import bs58 from 'bs58'
import { buildMetadataInstruction, type TokenMetadata } from './metadata'
import {
  MINT_SIZE, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, createInitializeMint2Instruction,
  createAssociatedTokenAccountIdempotentInstruction, createMintToCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'

/** No persistence or logging: callers keep the signer only for the current page session. */
export function importMintSigner(value: string): Keypair {
  let bytes: Uint8Array | undefined
  try {
    const text = value.trim()
    if (text.startsWith('[')) {
      const values: unknown = JSON.parse(text)
      if (!Array.isArray(values) || values.length !== 64
        || !values.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error()
      bytes = Uint8Array.from(values)
    } else {
      bytes = bs58.decode(text)
    }
    if (bytes.length !== 64) throw new Error()
    return Keypair.fromSecretKey(Uint8Array.from(bytes))
  } catch {
    // Never include the user's input or a parser's error (which can contain the input).
    throw new Error('Enter a valid 64-byte Solana private key in base58 or JSON array format.')
  } finally { bytes?.fill(0) }
}

export function buildMintInstructions(
  payer: PublicKey, mint: PublicKey, recipient: PublicKey,
  amount: bigint, decimals: number, programId: PublicKey,
) {
  const ata = getAssociatedTokenAddressSync(mint, recipient, false, programId)
  return [
    createAssociatedTokenAccountIdempotentInstruction(payer, ata, recipient, mint, programId),
    createMintToCheckedInstruction(mint, ata, payer, amount, decimals, [], programId),
  ]
}

export function buildCreateTokenTransaction(options: {
  payer: PublicKey; mint: PublicKey; recipient: PublicKey; amount: bigint
  decimals: number; programId: PublicKey; freezeEnabled: boolean; mintRent: number
  metadata?: TokenMetadata | null
}) {
  const { payer, mint, recipient, amount, decimals, programId, freezeEnabled, mintRent } = options
  if (!programId.equals(TOKEN_PROGRAM_ID) && !programId.equals(TOKEN_2022_PROGRAM_ID)) throw new Error('Unsupported token program.')
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 9) throw new Error('Choose 0–9 decimal places.')
  const transaction = new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: mint, space: MINT_SIZE, lamports: mintRent, programId }),
    createInitializeMint2Instruction(mint, decimals, payer, freezeEnabled ? payer : null, programId),
  )
  if (options.metadata) transaction.add(buildMetadataInstruction(payer, mint, programId, options.metadata))
  if (amount > 0n) transaction.add(...buildMintInstructions(payer, mint, recipient, amount, decimals, programId))
  return transaction
}
