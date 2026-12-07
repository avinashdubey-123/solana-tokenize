# Standalone token studio

Open `index.html` in a modern browser. The file embeds all JavaScript, Solana
libraries, and styles; it has no runtime dependency on the frontend, a CDN, or a
build server. An internet connection is required to talk to Solana devnet.

For wallet extensions, serve this directory on localhost if the extension does
not allow access to local files:

```sh
python3 -m http.server 8080 --directory token-studio
```

Then open `http://localhost:8080`. Browser-wallet mode discovers Phantom,
Solflare, and Backpack through Wallet Standard, with a fallback for older injected providers.
Wallets must support signing legacy Solana transactions on devnet. Approve the
connection request in the extension; rejecting it leaves the page ready to retry.
Account switches and disconnections update the selected signer and clear any
transaction review. Extensions that block `file://` pages require localhost or
HTTPS; opening the HTML directly cannot bypass that browser restriction.
Use **Change wallet** to disconnect and select another provider, or select another
account in the same extension before reconnecting. Token settings stay in the form;
the previous signer and transaction review are cleared.
Private-key mode works without an extension. An RPC
provider may reject local-file requests or rate-limit the public devnet endpoint;
use localhost and/or your own devnet endpoint in **RPC settings** if needed.

- Create classic SPL or Token-2022 tokens with 0–9 decimals, optional freeze
  authority, an initial supply (zero is allowed), and a recipient wallet.
- Mint existing tokens with the current mint-authority signer.
- Choose **Add metadata** during creation of either standard to set a name,
  symbol, and hosted metadata JSON URI through Metaplex Token Metadata.
- Simulate and review every transaction before explicitly confirming submission.
- Check transaction status and view the resulting mint in Solana Explorer.

The selected signer retains mint authority. Creation, optional metadata creation,
and initial minting are atomic. Metadata uses Metaplex `CreateV1` with the selected
token program and the `Fungible` token standard. The signer is also the metadata
update authority; metadata remains mutable. This creates a Metaplex metadata
account, rather than using the Token-2022 native metadata extension.

Name, symbol, and URI are limited to 32, 10, and 200 UTF-8 bytes respectively.
Upload the JSON and any image before creating the token, then enter its public
HTTPS, `ipfs://`, or `ar://` URI. For example:

```json
{
  "name": "Example Token",
  "symbol": "EXM",
  "description": "My devnet test token",
  "image": "https://example.com/token.png"
}
```

The page does not upload or fetch this JSON. Wallets may take time to index new
metadata. The review includes the metadata fields, address, update authority,
and additional account funding (rent plus protocol fee) returned by simulation.
It will not proceed if the RPC omits those simulated costs.

Other Token-2022 extensions are not configured. Existing Token-2022 restrictions are checked during simulation and
execution. Devnet is enforced using the RPC genesis hash.

Use disposable devnet private keys, encoded as base58 or a JSON array of 64 bytes.
Keys stay in page memory, are never logged or persisted, and are dropped when
cleared, changing signing modes, or leaving the page. JavaScript cannot guarantee
secure memory erasure. The password input is cleared after each import attempt.
Only public addresses, unsigned simulations, and signed transactions go to RPC.

The editable sources and a reproducible builder are included. To rebuild or test,
use the existing dependencies installed in `frontend/node_modules` plus the
locked Metaplex dependencies in this directory (Node.js 24+):

```sh
npm ci --prefix token-studio --ignore-scripts
node token-studio/build.mjs
node --test --test-isolation=none token-studio/test.mjs
```

Tests use temporary generated keypairs, decode and sign transactions for both
token standards, and exercise the bundled UI with a minimal DOM test double.
Wallet tests cover injected providers, Wallet Standard, cancellation and retry,
account changes, disconnects, local-file guidance, and preserving mint signatures.
Metadata tests decode SDK instructions for both standards, verify authorities and
PDA derivation, validate byte limits and URI schemes, and exercise mocked RPC
simulation and review with the additional metadata costs.
They do not submit transactions. Visual browser checks and a funded devnet transaction
must be performed separately.
# solana-tokenize
