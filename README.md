# n8n-nodes-hres

This is an n8n community node for the [HRES API](https://api.hresyurii.com/docs). It removes image backgrounds and puts product photos on a pure white background, at the photo's full size.

The HRES API is compatible with the remove.bg API (the same requests and the same `X-Api-Key` header), so this node is a simple way to keep removing backgrounds in n8n after the remove.bg API closed for self-service sign-ups.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

- [Installation](#installation)
- [Operations](#operations)
- [Credentials](#credentials)
- [Compatibility](#compatibility)
- [Usage](#usage)
- [Pricing](#pricing)
- [Resources](#resources)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation:

1. In n8n, open **Settings → Community Nodes** and click **Install**.
2. Enter `n8n-nodes-hres` and confirm.
3. Add the **HRES** node to a workflow.

## Operations

| Operation | What it does | Output |
| --- | --- | --- |
| Remove Background | The subject on a transparent background (remove.bg-compatible request). Size, format (PNG, JPG, WebP), background colour, crop to subject, crop margin and subject type can be set. | Binary image |
| White Background | The product on pure white at the photo's full size (up to 10 MP). | Binary JPEG |
| Get Credits | The credits and free test photos left on your API key. | JSON |

The image comes from a binary field of the previous node (for example **Read/Write Files from Disk**, **HTTP Request** or a trigger with an attachment) or from a public image URL. The result is written to a binary field (`data` by default), together with its width, height and the credits charged.

The node can also be used as a tool by AI agents.

## Credentials

1. Open [api.hresyurii.com/keys](https://api.hresyurii.com/keys?src=integ-n8n&n=3), sign in with your e-mail and click **Create key**.
2. In n8n, create an **HRES API** credential and paste the key.

The credential test reads your balance, so a wrong key is reported at once.

## Compatibility

Tested with n8n 2.50.8 (self-hosted). The node has no runtime dependencies.

## Usage

A typical workflow: a trigger that brings product photos (Shopify, Google Drive, a form, an e-mail) → **HRES** (White Background) → upload the result back to your shop or storage.

- A photo that fails is not charged. The node reports the API's message (for example "not enough credits" or "the API key is not valid").
- White Background jobs normally take a few seconds. If the HRES queue is busy, the node waits for the job (up to 10 minutes) instead of failing.
- Turn on **Continue On Fail** in the node settings to keep a batch running when one photo fails.

## Pricing

Your first API key comes with free test photos. After that, one finished photo costs 1 credit ($0.01) at any size; failed photos are free. Credit packs start at $10 for 1,000 photos. Photos paid with a free test photo carry a small hresyurii.com mark at the bottom; photos paid with credits never do.

## Resources

- [HRES API documentation](https://api.hresyurii.com/docs)
- [HRES for n8n: setup in 4 steps](https://hresyurii.com/en/remove-bg-n8n/)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- Support: support@hresyurii.com

HRES is not affiliated with remove.bg or Canva. remove.bg is a trademark of its owner; it is named here only to describe API compatibility.

## License

[MIT](LICENSE.md)
