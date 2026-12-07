import { Buffer } from 'buffer'
import { PublicKey, TransactionInstruction } from '@solana/web3.js'
import { defaultProgramRepository } from '@metaplex-foundation/umi-program-repository'
import { createBaseUmi, createNoopSigner, none, percentAmount, publicKey } from '@metaplex-foundation/umi'
import { createV1, MPL_TOKEN_METADATA_PROGRAM_ID, TokenStandard } from '@metaplex-foundation/mpl-token-metadata'

export type TokenMetadata = { name: string; symbol: string; uri: string }
export const METADATA_PROGRAM_ID = new PublicKey(MPL_TOKEN_METADATA_PROGRAM_ID)

export function validateMetadata(input: TokenMetadata): TokenMetadata {
  const metadata = { name: input.name.trim(), symbol: input.symbol.trim(), uri: input.uri.trim() }
  for (const [field, limit] of [['name', 32], ['symbol', 10], ['uri', 200]] as const) {
    if (!metadata[field]) throw new Error(`Enter a metadata ${field === 'uri' ? 'URI' : field}.`)
    if (new TextEncoder().encode(metadata[field]).length > limit) {
      throw new Error(`Metadata ${field === 'uri' ? 'URI' : field} must be at most ${limit} UTF-8 bytes.`)
    }
    if (/[\u0000-\u001f\u007f]/.test(metadata[field])) throw new Error('Metadata must not contain control characters.')
  }
  let url: URL
  try { url = new URL(metadata.uri) }
  catch { throw new Error('Enter a valid HTTPS, ipfs://, or ar:// metadata JSON URI.') }
  if (!['https:', 'ipfs:', 'ar:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('Enter a valid HTTPS, ipfs://, or ar:// metadata JSON URI without credentials.')
  }
  return metadata
}

export function metadataAddress(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([
    Buffer.from('metadata'), METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer(),
  ], METADATA_PROGRAM_ID)[0]
}

/** Build only: no RPC calls or signatures are requested through Umi. */
export function buildMetadataInstruction(payer: PublicKey, mint: PublicKey, programId: PublicKey, input: TokenMetadata) {
  const data = validateMetadata(input)
  const umi = createBaseUmi().use(defaultProgramRepository())
  const authority = createNoopSigner(publicKey(payer.toBase58()))
  const [instruction] = createV1(umi, {
    mint: publicKey(mint.toBase58()), metadata: publicKey(metadataAddress(mint).toBase58()),
    payer: authority, authority, updateAuthority: authority,
    splTokenProgram: publicKey(programId.toBase58()),
    ...data, tokenStandard: TokenStandard.Fungible, sellerFeeBasisPoints: percentAmount(0),
    creators: none(), collectionDetails: none(), printSupply: none(), decimals: none(), isMutable: true,
  }).getInstructions()
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programId), data: Buffer.from(instruction.data),
    keys: instruction.keys.map(key => ({ ...key, pubkey: new PublicKey(key.pubkey) })),
  })
}
