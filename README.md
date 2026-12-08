# n8n-nodes-erechnungsampel

Official n8n community node for **[eRechnungsAmpel](https://erechnungsampel.de)** — validate, visualize, and convert German e-invoices (**XRechnung** and **ZUGFeRD / Factur-X**, EN 16931) using the official **KoSIT validator**.

## Operations

### Invoice
- **Validate** (`POST /v1/validate`): Runs 4-layer validation on an XRechnung (UBL/CII XML) or ZUGFeRD/Factur-X (PDF/A-3) binary file — official **KoSIT validator** (`BR-*`, `BR-DE-*`, `ERA-*`), **SEPA IBAN Mod-97**, **ZUGFeRD PDF-vs-XML visual check** (*Sichtbild-Abgleich*), and optional live **EU VIES VAT ID** check (**Options → Check EU VAT ID via VIES** → `?check_vies=true`). Returns the traffic light (`green`, `yellow`, `red`), structured rule violations in German or English (**Options → Language**), `checks`, and extracted `invoice` summary data.
- **Visualize as PDF** (`POST /v1/visualize`): Renders an XRechnung XML or ZUGFeRD PDF into a readable German PDF (`rechnung.pdf`) and exposes validation headers (`trafficLight`, `format`, `profile`, `errors`, `warnings`) in the item JSON.

### Conversion
- **Create** (`POST /v1/conversions`): Submits a regular PDF invoice (max 20 MiB, 10 pages) for EN 16931 field extraction. Optionally waits until extraction completes (`ready` or `failed`) and returns `fields`, `draft`, `warnings`, and `hints`.
- **Get** (`GET /v1/conversions/{id}`): Polls the status and extracted fields of a conversion.
- **Confirm** (`POST /v1/conversions/{id}/confirm`): Sends reviewed EN 16931 fields (`draft`) and returns a KoSIT-validated `xrechnung-cii`, `xrechnung-ubl`, `zugferd-en16931`, or `zugferd-xrechnung` binary file together with the decoded validation report.
- **Delete** (`DELETE /v1/conversions/{id}`): Immediately deletes a pending conversion and releases reserved credits.

### Account
- **Get Balance** (`GET /v1/account`): Checks your active plan, remaining credit balance, and credit cost per operation without consuming credits.

## Typical workflow (German B2B / Steuerkanzlei)

1. **Email Trigger (IMAP / Gmail / Microsoft Outlook)** receives an incoming supplier e-invoice attachment (`.xml` or `.pdf`).
2. **eRechnungsAmpel → Invoice: Validate** checks the file against the official KoSIT ruleset.
3. **IF node** branches on `{{$json.traffic_light}}`:
   - `green` → **eRechnungsAmpel → Invoice: Visualize as PDF** → forward the readable PDF + original XML to your accounting inbox or DMS.
   - `red` → notify accounting or draft a supplier correction email citing the exact `BR-DE-*` rule violations.

## Installation

### In n8n (Community Nodes)
1. Open **Settings → Community Nodes** in your n8n instance.
2. Select **Install** and enter `n8n-nodes-erechnungsampel`.
3. Confirm installation and reload n8n.

### Manual (self-hosted npm)
```bash
npm install n8n-nodes-erechnungsampel
```

## Credentials

Create an **eRechnungsAmpel API** credential in n8n:
- **API Key**: Create a key (`era_live_...`) in your [eRechnungsAmpel Dashboard](https://erechnungsampel.de/dashboard/keys). API access is included from the **Free** plan (50 validation credits/month, up to 2 active keys — no credit card required), with higher quotas on **Starter** (500 credits/month, 5 keys) and **Pro** (3,000 credits/month, 20 keys). Regular PDF conversions require Starter or Pro (1 trial conversion included on Free).
- **Base URL**: `https://api.erechnungsampel.de` (default).

Clicking **Test** in n8n calls `GET /v1/account` and validates your API key without consuming credits.

## Error handling (`Continue On Fail`)

When **Continue On Fail** is enabled on the node, API errors (including binary responses from `Invoice: Visualize as PDF` and `Conversion: Confirm`) are decoded from RFC 9457 JSON into structured item fields: `error`, `statusCode`, `code` (e.g. `insufficient_credits`, `plan_without_conversion`, `invalid_invoice`), `detail`, and `requestId`. This lets batch workflows route `402` or `422` failures cleanly with an **IF** or **Switch** node.

## Privacy and scope

- Invoice files are processed on a server in **Frankfurt, Germany**, are deleted within **30 minutes**, and are never logged.
- eRechnungsAmpel validates technical format compliance (EN 16931 / XRechnung / ZUGFeRD). It does not store an invoice archive and does not provide tax advice.
- Operated by Nelson José Dias Mello Ltda. (Minha Landing) — [Documentation](https://erechnungsampel.de/en/docs) · [Privacy Policy](https://erechnungsampel.de/en/privacy).

## Development

```bash
npm install
npm run lint
npm run build
npm test
npx @n8n/scan-community-package .
```

## License

[MIT](./LICENSE)
