import { Buffer } from 'buffer'
import { Connection, Keypair, PublicKey, Transaction, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js'
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, NATIVE_MINT, NATIVE_MINT_2022,
  MINT_SIZE, ACCOUNT_SIZE, unpackMint, getAssociatedTokenAddressSync, getAccountLenForMint,
  ExtensionType, getAccountLen,
} from '@solana/spl-token'
import { parseMintAmount, formatMintAmount, MAX_TOKEN_AMOUNT } from './amounts.ts'
import { importMintSigner, buildMintInstructions, buildCreateTokenTransaction } from './transactions.ts'
import { connectBrowserWallet } from './wallets.js'
import { metadataAddress, validateMetadata } from './metadata.ts'

window.Buffer = Buffer
const $ = id => document.getElementById(id)
// getGenesisHash returns the full hash, not the truncated CAIP-2 chain identifier.
const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
const state = { mode: 'create', signing: 'key', standard: 'classic', signer: null, wallet: null, loaded: null, review: null, receipt: null, busy: false }
const sol = value => `${(value / LAMPORTS_PER_SOL).toLocaleString('en-US', { maximumFractionDigits: 9 })} SOL`
const explorer = path => `https://explorer.solana.com/${path}?cluster=devnet`
const errorMessage = err => err instanceof Error ? err.message : 'Something went wrong. Please try again.'
function showError(message = '') { $('error').textContent = message; $('error').hidden = !message }
function payer() { return state.signing === 'key' ? state.signer?.publicKey ?? null : state.wallet?.publicKey ?? null }
function setPressed(id, selected) { $(id).setAttribute('aria-pressed', String(selected)) }
function controls() {
  const address = payer()?.toBase58()
  $('workspace').disabled = state.busy
  $('workspace').hidden = !!state.review || !!state.receipt
  $('review').hidden = !state.review
  $('receipt').hidden = !state.receipt
  $('create-fields').hidden = state.mode !== 'create'
  $('existing-fields').hidden = state.mode !== 'existing'
  $('decimals').disabled = state.mode !== 'create'
  const metadataEnabled = state.mode === 'create' && $('add-metadata').getAttribute('aria-pressed') === 'true'
  $('metadata-fields').hidden = !metadataEnabled
  for (const id of ['metadata-name', 'metadata-symbol', 'metadata-uri']) {
    $(id).disabled = !metadataEnabled
    $(id).required = metadataEnabled
  }
  $('amount-label').textContent = state.mode === 'create' ? 'Initial supply (optional)' : 'Amount to mint'
  $('amount').required = state.mode === 'existing'
  $('amount').disabled = state.mode === 'existing' && !state.loaded
  $('key-entry').hidden = state.signing !== 'key' || !!state.signer
  $('key-ready').hidden = state.signing !== 'key' || !state.signer
  $('wallet-entry').hidden = state.signing !== 'wallet' || !!state.wallet?.publicKey
  $('wallet-ready').hidden = state.signing !== 'wallet' || !state.wallet?.publicKey
  $('key-address').textContent = state.signer?.publicKey.toBase58() ?? ''
  $('signer-address').hidden = !address
  $('signer-address').textContent = address ? `Fee payer & mint authority: ${address}` : ''
  $('signer-hint').hidden = !!address
  $('prepare').textContent = state.mode === 'create' ? 'Review token creation' : 'Review mint'
  $('prepare').disabled = state.busy || !address || (state.mode === 'existing' && !state.loaded?.mint.mintAuthority?.equals(payer()))
  $('change-wallet').disabled = state.busy
  $('confirm').disabled = state.busy || state.review?.payer !== address
  $('back').disabled = state.busy
  for (const id of ['check-confirmation', 'mint-more', 'create-another']) $(id).disabled = state.busy
  setPressed('create-tab', state.mode === 'create'); setPressed('existing-tab', state.mode === 'existing')
  setPressed('key-tab', state.signing === 'key'); setPressed('wallet-tab', state.signing === 'wallet')
  setPressed('classic-standard', state.standard === 'classic'); setPressed('new-standard', state.standard === '2022')
  $('token-info').hidden = !state.loaded
  if (state.loaded) {
    const { mint, programId } = state.loaded
    $('token-standard').textContent = programId.equals(TOKEN_2022_PROGRAM_ID) ? 'Token-2022' : 'Classic SPL Token'
    $('token-supply').textContent = formatMintAmount(mint.supply, mint.decimals)
    $('token-decimals').textContent = String(mint.decimals)
    $('token-authority').textContent = mint.mintAuthority?.toBase58() ?? 'Revoked permanently'
    const notice = !mint.mintAuthority ? 'Minting is permanently disabled for this token.'
      : address && !mint.mintAuthority.equals(payer()) ? 'Select the mint-authority wallet or private key to mint this token. Program-controlled mints need their own minting app.' : ''
    $('authority-notice').textContent = notice; $('authority-notice').hidden = !notice
  }
}
async function run(label, action) {
  if (state.busy) return
  state.busy = true; showError(); $('app-status').textContent = label; controls()
  try { await action() }
  catch (err) { showError(errorMessage(err)) }
  finally { state.busy = false; $('app-status').textContent = ''; controls() }
}
function reset() { state.review = null; showError(); controls() }
function setMode(mode) { if (state.busy || state.receipt) return; state.mode = mode; state.loaded = null; $('amount').value = ''; reset() }
function clearSigner() { state.signer = null; $('private-key').value = ''; state.review = null }
const walletChanged = () => { state.review = null; controls() }
function releaseWallet() {
  state.wallet?.dispose()
  state.wallet = null
}
function walletDisconnected() { releaseWallet(); state.review = null; controls() }
function setSigning(method) {
  if (state.busy) return
  clearSigner(); releaseWallet(); state.signing = method; reset()
}
function connection() {
  let endpoint
  try { endpoint = new URL($('rpc-url').value.trim()) }
  catch { throw new Error('Enter a valid devnet RPC URL in RPC settings.') }
  if (!['https:', 'http:'].includes(endpoint.protocol)) throw new Error('RPC URLs must use HTTP or HTTPS.')
  return new Connection(endpoint.href, {
    commitment: 'confirmed',
    fetch: async (...args) => {
      const response = await fetch(...args)
      // Do not echo provider error bodies, which may include API credentials.
      if (response.status === 401) throw new Error('RPC authentication failed (401). Use the full devnet RPC URL from your provider, including its API key if required. Check that the key is active, or choose Use public devnet RPC in RPC settings.')
      if (response.status === 403) throw new Error('RPC access denied (403). Check your provider’s allowed origins, IP restrictions, and API-key permissions, or choose Use public devnet RPC in RPC settings.')
      return response
    },
  })
}
async function requireDevnet(rpc) {
  if (await rpc.getGenesisHash() !== DEVNET_GENESIS_HASH) throw new Error('This tool only supports Solana devnet. Choose a devnet RPC endpoint.')
}
async function fetchMint(rpc, address) {
  await requireDevnet(rpc)
  const account = await rpc.getAccountInfo(address, 'confirmed')
  if (!account) throw new Error('No mint found at this address on devnet.')
  if (!account.owner.equals(TOKEN_PROGRAM_ID) && !account.owner.equals(TOKEN_2022_PROGRAM_ID)) throw new Error('Enter a classic SPL or Token-2022 mint address.')
  if (address.equals(NATIVE_MINT) || address.equals(NATIVE_MINT_2022)) throw new Error('Wrapped SOL cannot be minted. Choose another token.')
  let mint
  try { mint = unpackMint(address, account, account.owner) }
  catch { throw new Error('This is not a valid token mint. Use a mint address, not a token account.') }
  if (!mint.isInitialized) throw new Error('This mint has not been initialized.')
  return { mint, programId: account.owner }
}
function recipientAddress(feePayer) {
  let address
  try { address = $('recipient').value.trim() ? new PublicKey($('recipient').value.trim()) : feePayer }
  catch { throw new Error('Enter a valid recipient wallet address.') }
  if (!PublicKey.isOnCurve(address.toBytes())) throw new Error('The recipient must be a wallet address.')
  return address
}
async function prepare() {
  const feePayer = payer()
  if (!feePayer) throw new Error('Import a private key or connect a wallet first.')
  const rpc = connection()
  await requireDevnet(rpc)
  const recipient = recipientAddress(feePayer)
  let transaction, mintSigner, mint, decimals, rawAmount, programId, metadata = null, metadataFunding = 0, rent = 0
  const creating = state.mode === 'create'
  if (creating) {
    if ($('add-metadata').getAttribute('aria-pressed') === 'true') {
      metadata = validateMetadata({ name: $('metadata-name').value, symbol: $('metadata-symbol').value, uri: $('metadata-uri').value })
    }
    const value = $('decimals').value
    if (!/^\d+$/.test(value) || Number(value) > 9) throw new Error('Choose 0–9 decimal places.')
    decimals = Number(value)
    const amount = $('amount').value.trim()
    rawAmount = !amount || /^0+(?:\.0+)?$/.test(amount) ? 0n : parseMintAmount(amount, decimals)
    programId = state.standard === '2022' ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
    mintSigner = Keypair.generate(); mint = mintSigner.publicKey
    const mintRent = await rpc.getMinimumBalanceForRentExemption(MINT_SIZE)
    const accountSize = programId.equals(TOKEN_2022_PROGRAM_ID) ? getAccountLen([ExtensionType.ImmutableOwner]) : ACCOUNT_SIZE
    rent = mintRent + (rawAmount > 0n ? await rpc.getMinimumBalanceForRentExemption(accountSize) : 0)
    transaction = buildCreateTokenTransaction({ payer: feePayer, mint, recipient, amount: rawAmount, decimals, programId, freezeEnabled: $('freeze-enabled').checked, mintRent, metadata })
  } else {
    if (!state.loaded) throw new Error('Load an existing token first.')
    const current = await fetchMint(rpc, state.loaded.mint.address)
    state.loaded = current
    if (!current.mint.mintAuthority?.equals(feePayer)) throw new Error('The selected signer is not this token’s mint authority.')
    mint = current.mint.address; decimals = current.mint.decimals; programId = current.programId
    rawAmount = parseMintAmount($('amount').value, decimals)
    if (current.mint.supply + rawAmount > MAX_TOKEN_AMOUNT) throw new Error('The resulting supply would exceed the token limit.')
    transaction = new Transaction().add(...buildMintInstructions(feePayer, mint, recipient, rawAmount, decimals, programId))
    const ata = getAssociatedTokenAddressSync(mint, recipient, false, programId)
    if (!await rpc.getAccountInfo(ata, 'confirmed')) rent = await rpc.getMinimumBalanceForRentExemption(getAccountLenForMint(current.mint))
  }
  const latest = await rpc.getLatestBlockhash('confirmed')
  transaction.feePayer = feePayer; transaction.recentBlockhash = latest.blockhash
  const simulation = await rpc.simulateTransaction(new VersionedTransaction(transaction.compileMessage()), {
    sigVerify: false, commitment: 'confirmed',
    ...(metadata ? { accounts: { addresses: [metadataAddress(mint).toBase58()], encoding: 'base64' } } : {}),
  })
  if (simulation.value.err) throw new Error(`Simulation failed: ${JSON.stringify(simulation.value.err)}. Check the signer's devnet SOL balance and any token restrictions.`)
  if (metadata) {
    metadataFunding = simulation.value.accounts?.[0]?.lamports
    if (!Number.isSafeInteger(metadataFunding) || metadataFunding <= 0) throw new Error('The RPC did not return the simulated metadata account costs. Try another devnet RPC endpoint before reviewing again.')
  }
  const fee = await rpc.getFeeForMessage(transaction.compileMessage(), 'confirmed')
  if (fee.value === null) throw new Error('Could not estimate the fee. Try again.')
  if (payer()?.toBase58() !== feePayer.toBase58()) throw new Error('The signer changed. Review the transaction again.')
  state.review = {
    rpc, transaction, mintSigner, ...latest, payer: feePayer.toBase58(), recipient: recipient.toBase58(),
    mintAddress: mint.toBase58(), decimals, creating, amount: formatMintAmount(rawAmount, decimals),
    fee: fee.value, rent, metadata, metadataFunding,
    metadataAddress: metadata ? metadataAddress(mint).toBase58() : null,
    standard: programId.equals(TOKEN_2022_PROGRAM_ID) ? 'Token-2022' : 'Classic SPL Token',
    freezeEnabled: creating && $('freeze-enabled').checked,
  }
  showReview()
}
function showReview() {
  const review = state.review
  $('review-title').textContent = review.creating ? 'Review token creation' : 'Review your mint'
  $('review-details').replaceChildren()
  const rows = [
    ['Network', 'Solana devnet'], ['Token standard', review.standard],
    [review.creating ? 'New mint address' : 'Token mint', review.mintAddress],
    [review.creating ? 'Initial supply' : 'Mint amount', `${review.amount} tokens`], ['Decimals', String(review.decimals)],
    ...(review.creating ? [['Freeze authority', review.freezeEnabled ? 'Selected signer' : 'Disabled']] : []),
    ...(review.creating ? [['Metadata', review.metadata ? 'Metaplex Token Metadata' : 'None']] : []),
    ...(review.metadata ? [
      ['Token name', review.metadata.name], ['Symbol', review.metadata.symbol], ['Metadata URI', review.metadata.uri],
      ['Metadata address', review.metadataAddress], ['Metadata update authority', review.payer], ['Metadata updates', 'Enabled'],
    ] : []),
    ['Recipient', review.recipient], ['Fee payer & authority', review.payer],
    ['Signing method', state.signing === 'key' ? 'Private key in browser' : 'Connected wallet'],
    ['Estimated network fee', sol(review.fee)], ['Token account deposits', sol(review.rent)],
    ...(review.metadata ? [['Metadata deposit & protocol fee', sol(review.metadataFunding)]] : []),
    ['Estimated total SOL', sol(review.fee + review.rent + review.metadataFunding)],
  ]
  for (const [label, value] of rows) {
    const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = label; dd.textContent = value
    if (['Recipient', 'Fee payer & authority', 'New mint address', 'Token mint'].includes(label)) dd.className = 'mint-address'
    row.append(dt, dd); $('review-details').append(row)
  }
  $('confirm').textContent = review.creating ? 'Confirm & create token' : 'Confirm & mint tokens'
  $('review-note').textContent = `${review.creating ? 'Your signer retains mint authority so you can mint more later.' : 'Minting increases this token’s total supply.'} ${state.signing === 'key' ? 'Confirming signs and submits this transaction using the imported key.' : 'Your wallet will ask you to approve this transaction.'}`
}
function showReceipt() {
  const receipt = state.receipt
  const confirmed = receipt.status === 'confirmed', pending = receipt.status === 'pending'
  $('receipt-title').textContent = confirmed ? (receipt.creating ? 'Your token is ready' : 'Tokens minted') : pending ? 'Transaction submitted' : 'Transaction failed'
  $('receipt-message').textContent = confirmed ? `${receipt.amount} tokens minted on devnet.` : pending ? 'Waiting for on-chain confirmation. Check this transaction before trying again.' : 'No tokens were minted. A network fee may have been charged.'
  $('transaction-link').href = explorer(`tx/${receipt.signature}`)
  $('created-token').hidden = !confirmed
  $('created-address').textContent = receipt.mintAddress; $('token-link').href = explorer(`address/${receipt.mintAddress}`)
  $('check-confirmation').hidden = !pending; $('mint-more').hidden = pending; $('create-another').hidden = pending
}
async function submit() {
  const review = state.review
  if (!review || review.payer !== payer()?.toBase58()) throw new Error('The signer changed. Go back and review again.')
  await requireDevnet(review.rpc)
  if (await review.rpc.getBlockHeight('confirmed') > review.lastValidBlockHeight) {
    state.review = null; throw new Error('The review expired. Review again for a fresh transaction.')
  }
  if (state.signing === 'key') review.transaction.sign(state.signer, ...(review.mintSigner ? [review.mintSigner] : []))
  else {
    if (review.mintSigner) review.transaction.partialSign(review.mintSigner)
    const expectedMessage = Buffer.from(review.transaction.serializeMessage())
    const signed = await state.wallet.signTransaction(review.transaction)
    if (!expectedMessage.equals(Buffer.from(signed.serializeMessage()))) throw new Error('The wallet returned a different transaction. Review again.')
    review.transaction = signed
  }
  let signature
  try {
    signature = await review.rpc.sendRawTransaction(review.transaction.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed' })
  } catch (err) { state.review = null; throw err }
  state.receipt = { rpc: review.rpc, signature, amount: review.amount, mintAddress: review.mintAddress, creating: review.creating, status: 'pending' }
  state.review = null; showReceipt(); controls(); $('app-status').textContent = 'Confirming transaction…'
  try {
    const result = await review.rpc.confirmTransaction({ signature, blockhash: review.blockhash, lastValidBlockHeight: review.lastValidBlockHeight }, 'confirmed')
    state.receipt.status = result.value.err ? 'failed' : 'confirmed'
    if (result.value.err) showError('The transaction failed on-chain. A network fee may have been charged.')
  } catch { showError('The transaction was submitted, but confirmation is unavailable. Check its status before minting again.') }
  showReceipt()
}
async function checkConfirmation() {
  const receipt = state.receipt
  if (!receipt) return
  const { value: [status] } = await receipt.rpc.getSignatureStatuses([receipt.signature], { searchTransactionHistory: true })
  if (status?.err) receipt.status = 'failed'
  else if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') receipt.status = 'confirmed'
  else showError('Confirmation is still pending. Check Explorer before trying again.')
  showReceipt()
}

$('create-tab').addEventListener('click', () => setMode('create'))
$('existing-tab').addEventListener('click', () => setMode('existing'))
$('key-tab').addEventListener('click', () => setSigning('key'))
$('wallet-tab').addEventListener('click', () => setSigning('wallet'))
$('clear-key').addEventListener('click', () => { clearSigner(); reset() })
$('classic-standard').addEventListener('click', () => { state.standard = 'classic'; reset() })
$('new-standard').addEventListener('click', () => { state.standard = '2022'; reset() })
$('add-metadata').addEventListener('click', () => {
  if (state.busy) return
  const enabled = $('add-metadata').getAttribute('aria-pressed') !== 'true'
  setPressed('add-metadata', enabled)
  $('add-metadata').setAttribute('aria-expanded', String(enabled))
  $('add-metadata').textContent = enabled ? 'Remove metadata' : 'Add metadata'
  reset()
  if (enabled) $('metadata-name').focus?.()
})
$('import-key').addEventListener('click', () => {
  showError()
  try { state.signer = importMintSigner($('private-key').value) }
  catch (err) { showError(errorMessage(err)) }
  finally { $('private-key').value = ''; controls() }
})
$('private-key').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); $('import-key').click() } })
$('connect-wallet').addEventListener('click', () => run('Connecting wallet…', async () => {
  releaseWallet()
  state.review = null
  state.wallet = await connectBrowserWallet($('wallet-provider').value, walletChanged, walletDisconnected)
}))
$('change-wallet').addEventListener('click', async () => {
  if (state.busy) return
  await run('Disconnecting wallet…', async () => {
    const previous = state.wallet
    releaseWallet()
    state.review = null
    await previous?.disconnect()
  })
  $('wallet-provider').focus?.()
})
$('wallet-provider').addEventListener('change', () => { releaseWallet(); reset() })
$('mint-address').addEventListener('input', () => { state.loaded = null; reset() })
$('rpc-url').addEventListener('input', () => { state.loaded = null; reset() })
$('public-rpc').addEventListener('click', () => {
  if (state.busy) return
  $('rpc-url').value = 'https://api.devnet.solana.com'
  state.loaded = null
  reset()
})
$('load-token').addEventListener('click', () => run('Loading token…', async () => {
  state.loaded = null
  let address
  try { address = new PublicKey($('mint-address').value.trim()) }
  catch { throw new Error('Enter a valid Solana mint address.') }
  state.loaded = await fetchMint(connection(), address)
}))
$('studio-form').addEventListener('submit', event => { event.preventDefault(); return run('Simulating transaction…', prepare) })
$('confirm').addEventListener('click', () => run('Signing and submitting transaction…', submit))
$('back').addEventListener('click', reset)
$('check-confirmation').addEventListener('click', () => run('Checking confirmation…', checkConfirmation))
$('mint-more').addEventListener('click', () => {
  const address = state.receipt.mintAddress
  state.receipt = null; setMode('existing'); $('mint-address').value = address; $('load-token').click()
})
$('create-another').addEventListener('click', () => { state.receipt = null; setMode('create') })
window.addEventListener('pagehide', () => { clearSigner(); releaseWallet() })
window.addEventListener('pageshow', controls)
$('app-status').textContent = ''; controls()
