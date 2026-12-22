# TableTurn Decision Log

Mirrored from **TableTurn System Design Document v1.4 (`LV/DEL/SDD/2026-144`)** — Design approved by Ananya Rao on **21 December 2026**.

---

## 1. Confirmed Client Decisions (`C-01` – `C-10`)

| ID | Confirmed Decision | Source | Operational Reason |
|---|---|---|---|
| **C-01** | Each guest brand page displays only that brand's live, available dishes and prices. | BRD R8; Ananya Rao | Prevents brand confusion and cross-brand ordering errors. |
| **C-02** | Shared base tasks are grouped at the station; `brandId` is stored on both `Order` and `OrderItem`. | BRD R5; Ananya #1 | Cuts duplicate cooking while keeping packing & bag labels brand-specific. |
| **C-03** | Thalis: **Veg Mini** (dal, sabzi of the day, rice, roti); **Veg Deluxe** (+paneer makhani, +gulab jamun); **Chicken** (replaces paneer makhani with butter chicken gravy). | Ananya #2 | Replaces generic `Thali assembly` placeholder with real prep & veg validation. |
| **C-04** | Missing packaging code blocks packing for the affected dish. | Client clarification | Prevents packers from guessing packaging boxes. |
| **C-05** | Prep times normalised to integer minutes; ranges use maximum (e.g., `10-12` → `12`). | Client clarification | Ensures conservative, consistent promised-time calculations. |
| **C-06** | Rider delay >15 min marks hot items `re-heat` (not recook); >30 min Shift Lead decides. | Ananya #4 | Protects food temperature without unnecessary recook waste. |
| **C-07** | Sold-out status is kept **per kitchen** (HSR Layout vs. Whitefield independent). | Ananya #3 | Prevents HSR biryani stockout from hiding Whitefield biryani. |
| **C-08** | When two app prices differ, use the higher price temporarily; Harish Prabhu corrects later. | Ananya #5 | Prevents selling below app price while preserving audit trail. |
| **C-09** | **CR-01 Governance (Plan of Record):** Joseph D'Souza is the nutrition source; less-oil variants are deferred past 1 Jan 2027. Recorded under these exact names: **"24 December deadline"** (kcal/protein due 24 Dec 2026), **"25 December report"** (Go/No-Go report of all 15 dishes due 25 Dec 2026), and **"partial-launch rule"** (only `READY` dishes go live on 1 Jan 2027; unverified stay `HIDDEN`; 0 READY = Bowlful Fit held, 3 baseline brands go live either way) — **with the written-clearance rule attached:** a dish moves to `READY` only when every open blocker's single named owner clears it in writing (kcal/protein & VEG/NV: Joseph D'Souza; blank pkg, `LIVE=N`, `0:12` prep: Ananya Rao; app=own ₹209 & ext SKU: Harish Prabhu). | CR-01 Thread (21 Dec) | Protects nutrition, VEG/NV, packaging & price accuracy; protects 5 Jan 2027 rider handover. |
| **C-10** | **Combo Offers Deferred:** Do not build combo offers on brand pages before core acceptance; brand pages stay plain (brand name, colour, logo only). | Ananya Rao (21 Dec) | Protects agreed core scope (packing, handover, order screens). |

---

## 2. Proposed Design Assumptions (`A-01` – `A-08`)

| ID | Proposed Assumption | Reason / Risk Mitigated |
|---|---|---|
| **A-01** | Use generated UUID internal IDs for dishes/bases; keep Excel `SKU` as non-unique indexed text. | Source workbook repeats 4 SKUs across 8 rows (`BO102`, `BO103`, `BO114`, `WR125`). |
| **A-02** | Website/phone/non-app promised time: `placedAt + MAX(item.prepTimeMin) + 3 min packing`. | Uses BRD §11 #1 formula verbatim. |
| **A-03** | Station queue tie-breaker: `promisedReadyAt ASC`, then `acceptedAt ASC`. | Ensures deterministic FIFO ordering on equal deadlines. |
| **A-04** | Shift Lead promised-time changes broadcast immediately via Socket.io. | Keeps stations and packers synced on live SLAs. |
| **A-05** | Packing screen displays `brandName`, `brandColor`, and `packagingCode` prominently. | Enforces BRD R17 and prevents HSR-style mispacks. |
| **A-06** | Only Shift Lead or Admin may unlock a 3-strike locked handover (audited). | Enforces BRD R19 security rule. |
| **A-07** | Preserve supplied bag label & station slip layouts unchanged (masked code `**XX`). | Respects `Bowlful_document_formats.pdf` and prevents leaking full 4-digit codes. |
| **A-08** | Multi-kitchen flag for `ADMIN`, `HEAD_CHEF`, `VIEWER`; operational roles locked to one kitchen. | Reconciles BRD R1 with BRD §6 role scope. |

---

## 3. Pending Decisions & Open Items (`P-01` – `P-12`)

| ID | Open Item | Owner | Status / Due |
|---|---|---|---|
| **P-01** | Final guest-facing menu page layout (per brand). | Ananya / Vikram | Before UI lock |
| **P-02** | Missing packaging codes (9 dishes) & label normalisation. | Ananya Rao | Before load |
| **P-03** | External SKU disposition for 4 duplicated SKUs (8 rows). | Harish / Ananya | Before load |
| **P-04** | Rider-delay timer start event (**interim assumption: Option A — `promisedReadyAt`**, approved 21 Dec by Ananya Rao until Joseph/ops confirm). | Joseph / Ops | Interim Option A |
| **P-05** | Written approval of assumptions `A-01`–`A-08`. | Ananya Rao | Before full build |
| **P-06** | Canonical station map & 4 missing thali bases (`Dal`, `Sabzi of the day`, `Rice`, `Roti`) + `Gulab jamun`. **Must be signed off before dev uses them.** | Joseph D'Souza | Open (pre-use) |
| **P-07** | Meaning of `LIVE=N` (15 rows) + live GSTIN/FSSAI & brand header text. | Ananya Rao | Before UAT |
| **P-08** | 5 blank `PRICE_APPS`, 5 equal-to-own-site prices, 16 `VEG/NV` checks. | Harish & Joseph | Before load |
| **P-09** | CR-01 verified calories (kcal) & protein (g) for 15 Bowlful Fit dishes (**"24 December deadline"**, **"25 December report"**, **"partial-launch rule"** + written-clearance rule). | Joseph D'Souza | Due 24 Dec 2026 |
| **P-10** | Deferred "less-oil" base variant list (post-January backlog). | Joseph D'Souza | Post-Jan backlog |
| **P-11** | Written alignment of 1 Jan launch, 5 Jan UAT/rider handover, 7 Jan submission open, 12 Jan `v1.0.0`. | Ananya / Shaurya | Open |
| **P-12** | Station/tablet count: BRD §6 lists 7 station types × 2 kitchens = 14 vs. 12 screens total. | Ananya / Joseph | Open |
