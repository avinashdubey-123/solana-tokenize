import { getWallets } from '@wallet-standard/app'
import { PublicKey, Transaction } from '@solana/web3.js'

const wallets = getWallets()
const chain = 'solana:devnet'
const publicKey = value => new PublicKey(value?.toBytes?.()
  ?? (typeof value === 'string' || ArrayBuffer.isView(value) ? value : value?.toString()))

function selectAccount(accounts) {
  return accounts.find(account => account.chains.includes(chain)
    && account.features.includes('solana:signTransaction'))
}

export async function connectBrowserWallet(name, changed, disconnected) {
  const standard = wallets.get().find(wallet => wallet.name.toLowerCase() === name
    && wallet.features['standard:connect'] && wallet.features['standard:events']
    && wallet.features['solana:signTransaction']?.supportedTransactionVersions.includes('legacy'))

  if (standard) {
    let result
    try { result = await standard.features['standard:connect'].connect() }
    catch (error) {
      if (error?.code === 4001) throw new Error('Wallet connection was cancelled. Click Connect wallet to try again.')
      throw error
    }
    let account = selectAccount(result.accounts)
    if (!account) throw new Error('This wallet has no account that can sign devnet transactions. Enable Solana devnet in your wallet and reconnect.')
    const session = {
      get publicKey() { return account ? publicKey(account.publicKey) : null },
      async disconnect() {
        account = null
        await standard.features['standard:disconnect']?.disconnect()
      },
      async signTransaction(transaction) {
        if (!account) throw new Error('Wallet disconnected. Connect again before signing.')
        const [signed] = await standard.features['solana:signTransaction'].signTransaction({
          account, chain,
          transaction: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
        })
        return Transaction.from(signed.signedTransaction)
      },
      dispose: () => {},
    }
    session.dispose = standard.features['standard:events'].on('change', event => {
      if (!event.accounts) return
      account = selectAccount(event.accounts) ?? null
      if (account) changed()
      else disconnected()
    })
    return session
  }

  // Older extensions may expose only their injected Solana provider.
  const providers = {
    phantom: [window.phantom?.solana, window.solana?.isPhantom ? window.solana : null],
    solflare: [window.solflare?.solana, window.solflare, window.solana?.isSolflare ? window.solana : null],
    backpack: [window.backpack?.solana, window.backpack, window.solana?.isBackpack ? window.solana : null],
  }
  const candidates = providers[name] ?? []
  const provider = candidates.find(candidate => typeof candidate?.connect === 'function'
    && typeof candidate?.signTransaction === 'function')
  if (!provider) {
    if (window.location?.protocol === 'file:') {
      throw new Error('Wallet extensions cannot connect to this local file. Serve token-studio on localhost, open http://localhost:8080, and try again. See the command below.')
    }
    const label = { phantom: 'Phantom', solflare: 'Solflare', backpack: 'Backpack' }[name] ?? 'Selected wallet'
    throw new Error(`${label} was not detected. Install or enable the extension for this site, unlock it, then try again. Use HTTPS or localhost.`)
  }
  let result
  try { result = await provider.connect() }
  catch (error) {
    if (error?.code === 4001) throw new Error('Wallet connection was cancelled. Click Connect wallet to try again.')
    throw error
  }
  let address = result?.publicKey ?? provider.publicKey
  if (!address) throw new Error('No wallet address returned. Unlock the wallet and connect again.')
  let key = publicKey(address)
  const accountChanged = address => {
    try { key = address ? publicKey(address) : null }
    catch { key = null }
    if (key) changed()
    else disconnected()
  }
  const disconnect = () => { key = null; disconnected() }
  const removeListener = (event, callback) => {
    if (typeof provider.removeListener === 'function') provider.removeListener(event, callback)
    else provider.off?.(event, callback)
  }
  const session = {
    get publicKey() { return key },
    async disconnect() {
      key = null
      await provider.disconnect?.()
    },
    signTransaction: transaction => {
      if (!key) throw new Error('Wallet disconnected. Connect again before signing.')
      return provider.signTransaction(transaction)
    },
    dispose() {
      removeListener('accountChanged', accountChanged)
      removeListener('disconnect', disconnect)
    },
  }
  provider.on?.('accountChanged', accountChanged)
  provider.on?.('disconnect', disconnect)
  return session
}
