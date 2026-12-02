# Staff Operating Manual — Microgenesis Business Systems

**Document Version:** 3.0
**Last Updated:** December 1, 2026 (synced with `origin/dev` `decfe04`)
**Audience:** Microgenesis Business Systems Sales Coordinators, Logistics staff, Field Drivers, TASS specialists, and Administrators.
**Baseline:** `origin/dev` at `decfe04` (including PRs `#320`–`#379`)
**Basis:** Source verification of all five role workflows, two-step non-RMA completion sign-off, Logistics collection verification and RMA transport correction, TASS RMA-only dashboard/queues/6 slip categories/Daily Handoff/My Requests addition requests, Driver mobile flows, Admin user digital signatures, Multi-SAP/multi-AM Companies, and Addition Requests approval queues.

Download the [staff Word manual](USER_MANUALS.docx).

**Word edition:** Arial typography, black text and grayscale tables. Rebuild from the repository root with `node scripts/export-user-manual.cjs` (uses the workspace `docx` package directly; no Python required). The Word copy omits developer source links from staff instructions while retaining known limitations and verification notes.

These instructions describe repository behavior at baseline `decfe04` and do not by themselves establish live provider deployment settings.

---

## Table of Contents

1. [General System Operations & Navigation](#1-general-system-operations--navigation)
   * 1.1 [Sign-In & Session Security](#11-sign-in--session-security)
   * 1.2 [Layout & Navigation (Staff Roles)](#12-layout--navigation-staff-roles)
   * 1.3 [Operational Access Boundaries & Module Matrix](#13-operational-access-boundaries--module-matrix)
2. [Sales Coordinator User Manual](#2-sales-coordinator-user-manual)
   * 2.1 [Dashboard & KPI Card Filtering](#21-dashboard--kpi-card-filtering)
   * 2.2 [Creating a Delivery, Sales Order, or Procurement Pick-up Record](#22-creating-a-delivery-sales-order-or-procurement-pick-up-record)
   * 2.3 [Managing Existing Records, Drafts & Transport Sign-Off](#23-managing-existing-records-drafts--transport-sign-off)
3. [Logistics Officer User Manual](#3-logistics-officer-user-manual)
   * 3.1 [Driver Assignment, Coverage Matching & RMA Correction](#31-driver-assignment-coverage-matching--rma-correction)
   * 3.2 [Using the Delivery Calendar & Driver Board](#32-using-the-delivery-calendar--driver-board)
   * 3.3 [Generating Route Slips, Receiving TASS Handoffs & Verifying Collections](#33-generating-route-slips-receiving-tass-handoffs--verifying-collections)
   * 3.4 [Managing Field Exceptions & Transport on a Driver's Behalf](#34-managing-field-exceptions--transport-on-a-drivers-behalf)
   * 3.5 [Managing the Driver Roster & Assistants](#35-managing-the-driver-roster--assistants)
4. [Field Driver User Manual (Mobile)](#4-field-driver-user-manual-mobile)
   * 4.1 [Daily Run Queue & Interface](#41-daily-run-queue--interface)
   * 4.2 [Step-by-Step Delivery Execution (ePOD)](#42-step-by-step-delivery-execution-epod)
   * 4.3 [Field Exception Handling & Dispatch Coordination](#43-field-exception-handling--dispatch-coordination)
5. [TASS Specialist User Manual (RMA Operations)](#5-tass-specialist-user-manual-rma-operations)
   * 5.1 [TASS Dashboard, RMA Creation & Work Queues](#51-tass-dashboard-rma-creation--work-queues)
   * 5.2 [RMA Two-Step Receipt, Completion, Daily Handoff & Digital Signatures](#52-rma-two-step-receipt-completion-daily-handoff--digital-signatures)
   * 5.3 [Requesting New Companies & Suppliers (My Requests)](#53-requesting-new-companies--suppliers-my-requests)
6. [System Administrator User Manual](#6-system-administrator-user-manual)
   * 6.1 [Operational View-Only Guardrails](#61-operational-view-only-guardrails)
   * 6.2 [Managing User Accounts, Driver Logins & Digital Signatures](#62-managing-user-accounts-driver-logins--digital-signatures)
   * 6.3 [Managing Master Data & Addition Requests](#63-managing-master-data--addition-requests)
   * 6.4 [Policy Editor, Access Control & Integrations](#64-policy-editor-access-control--integrations)
   * 6.5 [System Audit Log & Forensics](#65-system-audit-log--forensics)
7. [Error Handling & Conflict Resolution Guide](#7-error-handling--conflict-resolution-guide)
8. [Known Limitations & Verification Status](#8-known-limitations--verification-status)

---

## 1. General System Operations & Navigation

### 1.1 Sign-In & Session Security
* **Accessing the Portal:** Open the web portal (desktop browser for staff roles, mobile browser for Drivers).
* **Authentication Options:**
  1. **Email / Password:** Enter your Microgenesis email and credentials, then click **Sign In**.
  2. **Microsoft 365 / Entra ID:** Click **Sign in with Microsoft** for corporate SSO (available only when enabled for the corporate tenant and your account has been pre-approved by an Admin).
* **Session Lifecycle:**
  * Sessions use secure `httpOnly` cookies (`mg_session`) valid for 8 hours, paired with `X-CSRF-Token` write protection.
  * Active permissions refresh automatically every 30 seconds or whenever your browser regains focus.
* **Timezone Standard:** All operational dates, dispatch schedules, RMA aging, and completion counters operate strictly on **Asia/Manila (UTC+8)** time.

### 1.2 Layout & Navigation (Staff Roles)
* **Collapsible Sidebar Rail:**
  * Press the collapse button or `Ctrl+B` on desktop to toggle the rail.
  * Top links show **Main** and **Dashboard**, followed by four collapsible sections as permitted for your account: **Operations**, **Fleet & Activity**, **Master Data** (including **My Requests** with a pending count badge for TASS), and **Reports & Admin** (**Data Sampler** appears only in local development environments).
  * If you open a restricted screen and **Request Temporary Access** appears, enter **Module / Screen Needed** and **Reason for Request**, then click **Copy Request Details** (`Request Details Copied`) and send the copied details directly to an Administrator.
* **Account Menu (Top-Right):** Open your profile menu for **Settings** (including **Digital Signature** upload/preview/removal), **Help**, and **Log out**.
* **Global Search (`Ctrl+K`):** Press `Ctrl+K` / `Cmd+K` or click the top search box to jump to records by **Record No.** (`DEL-26-00042`), **RMA Document Reference** (`RTC120126-01`), SAP #, company, or driver name, as well as accessible screens and directories.
* **Record Numbers & RMA Slip References:** Every record receives an immutable `{PREFIX}-{YY}-{NNNNN}` **Record No.** (`DEL`, `RMA`, `PUP`, `SO`, `COL`) when saved. Every RMA record additionally receives a server-generated **RMA Reference** (`<SLIP_PREFIX><MMDDYY>-<NN>`) used as the primary identifier in RMA tables and TASS dashboard panels.
* **Toasts & Feedback:** Action confirmations and validation alerts appear in the bottom-right corner.

### 1.3 Operational Access Boundaries & Module Matrix
To enforce strict audit trails and separation of duties, the system enforces the **Operational Module Access Rules** ([`server/src/services/moduleAccessRules.ts`](../server/src/services/moduleAccessRules.ts) & [`docs/MODULE_ACCESS.md`](./MODULE_ACCESS.md)):

| Module | Sales Coordinator | Logistics | TASS | Admin | Driver |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Deliveries** | Create, edit (pre-dispatch), submit, **Transport sign-off** | Assign driver, schedule, Pending/Reschedule | No access | View only | Assigned runs: Start transport, Complete transport |
| **RMA** | No access | View, assign driver (`Logistics Transport` only), Start/Complete transport (post-switch), correct completed transport | Create, edit, `Daily Handoff`, physical receipt, final completion | View only | Assigned `Logistics Transport` RMAs: Start transport, Complete transport |
| **Procurement Pick-up** | Create, edit (pre-dispatch), submit, **Transport sign-off** | Assign driver, schedule, Pending/Reschedule | No access | View only | Assigned runs: Start transport, Complete transport |
| **Sales Orders** | Create, edit (pre-dispatch), submit, **Transport sign-off** | Assign driver, schedule, Pending/Reschedule | No access | View only | Assigned runs: Start transport, Complete transport |
| **Accounting Collection** | Create, edit, submit, **Transport sign-off** | Create, edit, assign driver, run, Pending/Reschedule, **Verify collection** | No access | Create, edit, manage under granted actions (**no** verification) | Assigned collections: Start transport, Complete transport |

> [!IMPORTANT]
> Role capabilities depend on current server permissions, immutable role ceilings, and record state.
>
> **Strict Role Guardrails:** Administrators are **view-only** on Deliveries, RMA, Procurement Pick-up, and Sales Orders. Only **Sales Coordinators** sign off non-RMA transport handoffs (`Transport Complete` → `Delivered`). Only **Logistics** verifies **Accounting Collections**. Only **TASS** confirms RMA physical receipt and completes RMAs.

---

## 2. Sales Coordinator User Manual

**Primary Purpose:** Order creation across Deliveries, Procurement Pick-up, Sales Orders, and Collections; Company/Account Manager selection; draft management; and final **Transport Verification Sign-Off**.
**Access:** Default screens include **Main**, **Dashboard**, **Deliveries**, **Accounting Collection**, **Procurement Pick-up**, **Sales Orders**, **Customers**, **Suppliers**, **AM Directory**, and **Transaction Center** (not Delivery Calendar).

```mermaid
flowchart LR
    Start([New Order]) --> Form[Open New Record Form]
    Form --> Choice{Complete Info?}
    Choice -->|Missing SAP/Date| Draft[Save as Draft\nHidden from Drivers]
    Choice -->|Ready| Submit[Submit Record\nStatus: Scheduled]
    Submit --> Transit[Logistics Dispatches & Driver Completes Transport\nStatus: Transport Complete]
    Transit --> SignOff[Sales Coordinator Reviews POD Photo\nConfirm Receipt / Collection → Delivered]
```

### 2.1 Dashboard & KPI Card Filtering
1. Log in to open the **Sales dashboard**.
2. Click KPI filter tiles (**Scheduled today**, **Pending driver assignment**, **On hold**, **Rescheduled**, **Completed today** [Deliveries]) or compact **Needs attention** actions to open filtered lists. *(Clear the active dashboard filter chip to restore the full list.)*
3. Use the **Awaiting verification** panel to jump directly to **`Transport Complete`** records (across Deliveries, Collections, Procurement Pick-ups, and Sales Orders) waiting for your POD proof review and final sign-off.
4. Use the **In transit** panel below the chart to monitor active runs across **Deliveries**, **Accounting Collection**, **Procurement Pick-up**, and **Sales Orders**.

### 2.2 Creating a Delivery, Sales Order, or Procurement Pick-up Record
1. Navigate to **Main**, **Deliveries**, **Procurement Pick-up**, or **Sales Orders**.
2. Click **+ New Record** at the top-right.
3. **Fill in Mandatory Information:**
   * **Company Name \*:** Search and select an existing verified company from the dropdown. If the company has **one** active Account Manager, it auto-fills; if it has multiple, its assigned AMs appear at the top of the **Account Manager** selector. Select from available **SAP number** chips when applicable (`Walk-in` companies have none).
   * **Priority \*:** Choose `1 - Low`, `2 - Moderate`, or `3 - High`.
   * **Reference (SAP Number) \*:** Enter or pick the order/invoice number (mandatory for non-draft submission).
   * **Area & Address:** Enter destination area (e.g., `Makati`, `BGC`) and full street address. *(**Auto Fill** appears only in local development environments.)*
   * **Delivery Date \*:** Scheduled Asia/Manila fulfillment date.
   * **Line Items & Optional Attachments:** Add SKU/Description rows (`+ Add Item`) and optional supporting files (`PDF`, `JPG`, `PNG`, `DOCX`, `XLSX`).
4. **Save as Draft** (`Draft`, hidden from Drivers) or **Submit** (`Scheduled`, notifies Logistics).

### 2.3 Managing Existing Records, Drafts & Transport Sign-Off
* **Transport Verification Sign-Off (`Transport Complete` → `Delivered`):**
  * When a Driver or Logistics marks a non-RMA run complete, the record moves to **`Transport Complete`** and appears in your **Awaiting verification** dashboard queue.
  * Open the record (`Verification` / Overview cue), inspect the Driver's proof photo (**`Photo reviewed for sign-off`**), check `Received by` and `Transport Time Out`, enter required **Verification remarks \***, and click **`Confirm receipt and complete`** (or **`Verify collection and complete`** for Accounting Collection).
  * This finalizes the record to **`Delivered`**, sends the Account Manager/Billing completion email, and notifies Logistics when an Accounting Collection is ready for collection verification.
* **Returning a Record to Draft:** On a `Scheduled` record before Time In / transport start, click **Return to Draft** and enter remarks.
* **Company History Lookup:** Click the company name header link in any workspace to open a slide-over panel showing accessible historical runs and assigned Account Managers for that company.

---

## 3. Logistics Officer User Manual

**Primary Purpose:** Driver & vehicle dispatch (including `Logistics Transport` RMAs), starting/completing runs on behalf of drivers when needed, Delivery Calendar & Driver Board management, exception handling, Accounting Collection verification, and receiving TASS daily RMA handoffs.
**Access:** Default screens include **Main**, **Dashboard**, **Deliveries**, **RMA**, **Accounting Collection**, **Procurement Pick-up**, **Sales Orders**, **Delivery Calendar**, **Driver View**, **Driver Board**, **Driver Manager**, **Customers**, **Suppliers**, and **Transaction Center** (plus **Reports** when granted).

```mermaid
flowchart TD
    Review[Review Transport Requests Panel] --> Workspace[Open Record Workspace]
    Workspace --> RankDrivers[Review Area / Subregion Coverage Ranking]
    RankDrivers --> Assign[Assign Driver, Vehicle & Assistants]
    Assign --> Calendar[Monitor Calendar, Driver Board & Route Slips]
    Calendar --> Exceptions[Handle Pending, Rescheduled & RMA Transport Corrections]
    Exceptions --> CollectVerify[Verify Signed-Off Accounting Collections]
```

### 3.1 Driver Assignment, Coverage Matching & RMA Correction
1. On the **Logistics dashboard**, review the four KPI tiles (**Assigned to drivers today**, **No driver assigned**, **Completed today**, **On hold or rescheduled**), plus **Transport requests** and **Drivers out for delivery** panels:
   * **Transport requests** (also opened by **No driver assigned**) lists unassigned driver jobs across **all four non-RMA categories** (including **Accounting Collection**) plus **`Logistics Transport` RMAs**, with per-type drill-down links.
   * **Completed today** counts finalized runs across all visible categories (`completionSignedOffAt` / `rmaCompletedAt`) and opens the paginated **Records completed today** dialog (`Transport Complete` awaiting Sales sign-off is excluded).
   * **Drivers out for delivery** tracks started/assigned active runs across all five transport categories.
2. Open any unassigned record to assign a **Driver** (sorted by exact **Area**, then **Subregion**, then full roster), **Vehicle**, and optional **Driver Assistants** with required remarks. For `Logistics Transport` RMAs, use **Save assignment** in the RMA workflow panel.
3. **Correcting Completed RMA Transport (`Edit driver completion details`):** After an RMA's Logistics transport is completed, Logistics can open the RMA workflow panel and update transport recipient, start time, or completion timestamp (`PATCH /records/:id/rma-transport-correction`) with mandatory remarks.

### 3.2 Using the Delivery Calendar & Driver Board
* **Delivery Calendar:** Monthly grid showing per-day run counts. Click a date to open its paginated list (25 rows/page) and jump into any record workspace.
* **Driver Board:** Column view grouped per driver. Changing a card's **Reassign** selector saves immediately; wait for confirmation before navigating away.

### 3.3 Generating Route Slips, Receiving TASS Handoffs & Verifying Collections
* **Generating Route Slips & Manifests:** On list screens, filter by **Driver** or date as needed, open **Route Slip**, select export period (`Single day`, `From date onward`, `From–To range`) and paper size (`A4`, `Letter`, `Legal`), then preview and download **Current Status** or **Status Trail** exports (`Excel`, `PDF`, or `Word`).
* **Receiving TASS Daily RMA Handoffs:** When TASS triggers **Dispatch to Logistics**, designated Logistics recipients receive an in-app bell notification and (when email transport is active) an email carrying `Tass_Route_MMDDYY.pdf` and `DRRMMDDYY.xlsx`.
* **Verifying Accounting Collections (Logistics-Only):**
  1. Wait until a **Sales Coordinator** has completed Transport Verification Sign-Off on the Accounting Collection (`Delivered` / `Pending Verification` badge).
  2. Open the collection record, inspect the Driver's cheque/receipt proof photo, open the **Verification** tab, and click **`Verify Collection of ₱…`** (or **`Mark as Collection Verified`**).
  3. Verification records your Logistics account and timestamp once (`409` prevents duplicate verification).

### 3.4 Managing Field Exceptions & Transport on a Driver's Behalf
* **Start Transport / Mark as Delivered / Mark as Collected:** In record workspaces (or RMA panel after the Logistics transport switch), Logistics can start transport (`StartTransportDialog`) or complete transport (`MarkDeliveredDialog`) for an assigned driver using required remarks, verified JPG/PNG POD photo, and `Received by`.
* **Marking Pending or Rescheduled:** Only staff manage postponements:
  * **`Pending`:** Available once Time In / transport start is recorded, with mandatory remarks.
  * **`Rescheduled`:** Clears run timestamps and requires remarks. When rescheduling **`Deliveries`** (in either **Record Workspace** or **Drivers → View**), enter **`New Delivery Date *`**. Other categories reschedule with remarks alone (update planned dates separately if needed).

### 3.5 Managing the Driver Roster & Assistants
* Open **Driver Manager** (**Manager** tab inside Drivers).
* Logistics may add **Assistants** (**Add Assistant**), update driver/assistant coverage areas and active flags. Adding new `DRIVER` entries, renaming Drivers, or linking `DRIVER` login accounts requires an **Administrator**.

---

## 4. Field Driver User Manual (Mobile)

**Primary Purpose:** Mobile execution of assigned runs, transport confirmation, Proof of Delivery (POD) upload, and transport completion.
**Access:** Dedicated mobile view (`Microgenesis Field Mobile`, `/driver_dashboard`) with no desktop sidebar.

```mermaid
flowchart TD
    Login[Log In on Mobile] --> Queue[Review Active Queue]
    Queue --> Start[1. Tap 'Start transport' & Confirm\nOptional Note]
    Start --> Transit[Status: In Transit\n'Transport started: HH:MM']
    Transit --> Photo[2. Upload Verified JPG/PNG POD Photo]
    Photo --> Receiver[3. Enter 'Received by *' & Completion Remarks]
    Receiver --> Finish[4. Tap 'Complete transport']
    Finish --> Kind{RMA Run?}
    Kind -->|No| SalesWait[Status: Transport Complete\nDone Today: 'Awaiting Sales verification']
    Kind -->|Yes| TassWait[Transport Complete\nAwaiting TASS Physical Receipt]
```

### 4.1 Daily Run Queue & Interface
1. Log in on your smartphone browser to view **`Microgenesis Field Mobile`** with today's Asia/Manila date and **Refresh** control.
2. Switch between **`Active`** (today's and overdue runs) and **`Done today`** (completed runs and runs awaiting verification/receipt). Future-dated unstarted runs appear read-only under **Upcoming and other dates**.
3. Standardized job cards display Category badge, Company, destination Area, copyable **Ref**, expandable item details (**Show more**), and overdue lateness badges.

### 4.2 Step-by-Step Delivery Execution (ePOD)
1. **Tap `Start transport`:** Tap **Confirm** (or add an optional message under **Note (optional)**; leaving it blank stores `Transport started`). Status moves to **`In Transit`**.
2. **Upload POD Photo:** Upload at least one valid **JPG/JPEG or PNG** delivery/receipt photo (`PDF`, `DOCX`, and `XLSX` are accepted as supporting files only; `.doc` is rejected). Limits: **10 MiB/file**, **10 files / 50 MiB per record**.
3. **Enter Receiver Name & Remarks:** Type the recipient's full name in **`Received by *`** (1–120 characters) and enter required completion remarks.
4. **Tap `Complete transport`:**
   * **Ordinary Runs (Deliveries, Pick-up, Sales Orders, Collections):** Server verifies stored image bytes, stamps **Time Out**, transitions the run to **`Transport Complete`** (`Transport complete. Awaiting Sales verification.`), and lists it in **`Done today`** with **`Awaiting Sales verification`** until a Sales Coordinator completes sign-off.
   * **RMA Runs:** Marks **Logistics transport complete** (`Transport complete. Waiting for TASS receipt.`); TASS completes physical receipt and final RMA completion separately.

### 4.3 Field Exception Handling & Dispatch Coordination
* Mobile cards expose only **`Start transport`** and **`Complete transport`**.
* If a client site is closed or cannot be completed, contact **Logistics** to mark the run **`Pending`** or **`Rescheduled`**.

---

## 5. TASS Specialist User Manual (RMA Operations)

**Primary Purpose:** End-to-end **RMA** intake across 6 slip categories, daily printing/digital handoff to Logistics, lab physical receipt confirmation, final RMA completion, issuer digital signature setup, Suppliers access, and **My Requests** master-data addition requests.
**Access:** Default screens include **Main**, **Dashboard** (`TASS dashboard`), **RMA**, **Suppliers**, **Transaction Center** (RMA rows only), and derived **My Requests** (`/my-requests`). *(TASS has zero access to Accounting Collection or Procurement Pick-up.)*

```mermaid
flowchart LR
    Create[Create RMA Across 6 Slip Categories] --> Mode{Movement Method?}
    Mode -->|Logistics Transport| Dispatch[Daily Handoff Dispatch & Driver Transport]
    Mode -->|Supplier / Internal / TXO| Direct[Direct Arrival / Internal Transfer]
    Dispatch --> Receipt[Step 1 of 2: Confirm Physical Receipt\nEditable Manila Receipt Date + Remarks]
    Direct --> Receipt
    Receipt --> Complete[Step 2 of 2: Complete RMA\nEditable Completion Date + Remarks → Delivered]
```

### 5.1 TASS Dashboard, RMA Creation & Work Queues
1. **TASS Dashboard:** Displays **6 KPI tiles** (**Awaiting TASS receipt**, **Awaiting completion**, **Open RMA** [stays neutral when 0], **On hold**, **In transit**, **Aging over 7 days**) and **3 live work queues** (**Ready for receipt**, **Open RMA needing attention**, **RMA in transit**), each leading with the **RMA Document Reference** (`Record No.` beneath). *(Note: `TXO` **Non-RMA Internal Transfers** are excluded from RMA dashboard counts and sidebar badges.)*
2. **Creating RMAs:** Open **RMA** → **+ New Record**:
   * Select one of **6 slip categories**: `POS` (Pull-Out Slip), `RTC` (Return to Client), `RTS` (Return to Supplier), `ARD` (Advance Replacement), `RR` (Receive Repair), or `TXO` (Transfer Order, with optional **Non-RMA Internal Transfer** toggle).
   * The **`RMA Reference`** (`<PREFIX><MMDDYY>-<NN>`) is auto-generated by the server on **Submit** or **Save as Draft** (never typed manually).
   * Pick Company (or click inline **`Request to add company`** if missing), choose **RMA Movement Method** (`Logistics Transport`, `Supplier Collection`, or `Internal / No Driver`), enter optional **Case Number** and RTC **Service Slip (`SS#`)**, add multi-contact **`RmaContact`** rows, add structured **Units/Items** (Serial Number or New + Defective SN pair, Purchase Date, SO#, Accessories, Problem Description, Repair Note, Status Tag), and fill separated **Client Slip Remarks** vs. **Internal Logistics Remarks**.
3. **RMA Table, Filters & Sticky Bulk Action Bar:** Filter by quick toggles (**Movement Method**, **Account Manager**, **Created By**, **Classification** [`RMA Only` / `Internal Transfers`], and **Slip Category**). Selecting rows reveals the bottom sticky 3-group **`#bulk-action-bar`** for bulk priority updates (`expected_version` protected against concurrent edits) and Daily Handoff actions.

### 5.2 RMA Two-Step Receipt, Completion, Daily Handoff & Digital Signatures
* **Daily Handoff (`DailyHandoffControl`):**
  * On the **RMA** toolbar or bulk bar, click **`Dispatch to Logistics`** to preview live eligible slips, attach the generated portrait client slips PDF (`Tass_Route_MMDDYY.pdf`) and clean 11-column **`Daily Route Slip`** (`DRRMMDDYY.xlsx`), notify selected Logistics recipients, and inspect truthful delivery state (`SENT`, `MOCKED`, `SKIPPED`, `FAILED`, or `UNCONFIRMED`, with local download fallback).
  * Use the handoff menu directly to download **`Extract Slips (PDF)`** (portrait client slips embedding your issuer **Digital Signature**) or **`Daily Route Slip (DRR)`**.
* **Issuer Digital Signature Setup:** Open your profile menu (top-right) → **Settings** → **Digital Signature** to upload a clean PNG/JPG signature (`<= 2 MiB`, `16–4096 px`).
* **Step 1 of 2 · Confirm Physical Receipt:** After driver transport completes (or immediately for Supplier/Internal RMAs), open the **RMA Workflow Panel**, review or adjust the **Receipt Date** (Asia/Manila calendar date, cannot be future or earlier than transport completion), enter required **Remarks**, and click **Confirm physical receipt**. *(No recipient field is prompted in the UI.)*
* **Step 2 of 2 · Complete RMA:** After inspection/testing finishes, adjust the **Completion Date** (cannot be future or earlier than Receipt Date), enter required **Remarks**, click **Complete RMA**, and confirm **`Complete this RMA?`**. Completed RMAs support controlled **Correction mode** when authorized edits are needed.

### 5.3 Requesting New Companies & Suppliers (`My Requests`)
1. Open **My Requests** under **Master Data** in the sidebar (shows a live pending request badge), or click **`Request to add company`** inline during RMA creation.
2. Click **Request Company / Supplier** to open the 2-column form (`Company` or `Supplier`), enter name, optional multi-SAP numbers / Account Managers / contact details (or Supplier categories) and notes, and submit.
3. Track request status (`PENDING`, `APPROVED`, `REJECTED`), inspect review notes in **Details**, or click **Resubmit** on rejected entries with updated details.

---

## 6. System Administrator User Manual

**Primary Purpose:** User provisioning, digital signature management, role & V1 policy administration, Company/Account Manager/Supplier-category master data, reviewing TASS **Addition Requests**, and inspecting audits/integrations.
**Access:** **Admin Panel** (`/admin`), **Admin dashboard**, **SKU Master**, and view-only access on granted operational screens (**Data Sampler** appears in local development builds only).

### 6.1 Operational View-Only Guardrails
* Administrators operate strictly in **view-only mode** for **Deliveries**, **RMA**, **Procurement Pick-up**, and **Sales Orders**.
* Admins can view records, run exports, and review audit logs, but cannot create/edit/assign/complete runs in those four modules, verify Accounting Collections (Logistics-only), sign off transport handoffs (Sales Coordinator-only), or confirm/complete RMAs (TASS-only).

### 6.2 Managing User Accounts, Driver Logins & Digital Signatures
1. Open **Admin Panel** → **User Management**.
2. **Create User:** Click **Create User**, enter Full Name, Email, Password, Role, and optional Microsoft Entra Object ID (required for SSO). For **`DRIVER`** accounts, link an eligible Driver profile or create one automatically.
3. **Manage Digital Signatures:** Check the **Digital Signature** column (`On file` / `None`) and open **`Signature`** from any user's row menu to upload, preview, replace, or remove their RMA slip signature.
4. **Deactivate / Delete:** Deactivate active accounts via row actions; deleting accounts linked to business records or `MasterDataAdditionRequest` history returns `409` (deactivate instead). Admins cannot deactivate or delete themselves.

### 6.3 Managing Master Data & Addition Requests
1. **Account Managers tab:** Add/edit/deactivate normalized unique Account Managers and optionally link active portal logins.
2. **Companies tab:** Add/edit/deactivate Companies with **0..N optional unique SAP numbers** and **0..N assigned Account Managers** (multi-select checkboxes).
3. **Addition Requests tab:** Review TASS-submitted Company/Supplier requests (tab displays pending count badge):
   * Click **`Approve & Create`**, adjust fields if needed, add optional review notes, and confirm to atomically create the Company/Supplier and notify TASS.
   * Click **`Reject`**, enter a mandatory **Rejection Reason** (3–1000 chars), and confirm.

### 6.4 Policy Editor, Access Control & Integrations
1. **Roles & Permissions tab:** Search roles and edit `V1` Role Policies (in default `LEGACY` mode, role policies are read-only candidate views) or manage **Individual account exceptions** with `expectedVersion` locking and **Reset to Role Default**. Immutable role ceilings remain enforced in both modes.
2. **Integrations tab:** Inspect live `MAIL_PROVIDER` state (`auto` / `graph` / `smtp` / `mock`, configuration readiness/errors, sender address), Microsoft SSO readiness, deployment identity, and send a test email (`POST /api/v1/admin/test-email`).

### 6.5 System Audit Log & Forensics
1. Open **Admin Panel** → **System Audit Log**.
2. Filter by **Action** (`All Actions`, `CREATE`, `UPDATE`, `DELETE`) and **From** / **To** Asia/Manila dates, then click **Apply Filters**.
3. Inspect **Timestamp**, **User**, **Action**, **Record** (short **Record No.**), and **Record Type**, expanding **`Record changes (n)`** or **`Permission changes (n)`** to compare before/after values.

---

## 7. Error Handling & Conflict Resolution Guide

| Error Message / Toast | Cause | How to Resolve |
| :--- | :--- | :--- |
| **`This record changed in another session...`** *(409 Conflict)* | Concurrent edit (`expected_edit_version` / `expected_version`), bulk RMA priority clash, or collection/addition request already processed. | Refresh/reopen the latest record or request before retrying. |
| **Role/action restriction** *(403 Forbidden)* | Admin write attempted on view-only module, SC attempted RMA access, TASS attempted collection/pick-up, or Logistics attempted unpermitted RMA edit. | Route the task to the authorized role per Section 1.3. |
| **`Drivers can only start transport or complete a run...`** | `DRIVER` attempted `Pending` or `Rescheduled`. | Ask **Logistics** to update postponement states. |
| **`Only TASS may confirm receipt or complete an RMA.`** | Non-TASS user attempted RMA receipt or completion. | Hand off to a **TASS** specialist. |
| **`Received By is required before completing this run.`** | Driver/Logistics left `Received by *` blank or over 120 chars during transport completion. | Enter the recipient's full name and retry. *(Note: TASS physical receipt does not ask for a recipient.)* |
| **`Upload at least one JPG or PNG delivery photo...`** | Transport completion attempted without a verified JPG/PNG image. | Upload a valid JPG/PNG POD photo (PDF/DOCX/XLSX count as supporting docs only; `.doc` is rejected). |
| **`Priority can't be changed after a record is Transport Complete or Delivered.`** | Attempted to change Priority after transport completion or final delivery. | Priority locks once transport completes or finishes. |
| **`Select a company from the list`** | Typed unverified company text in `Company Name *`. | Pick an existing company, or ask TASS/Admin via **My Requests** / **Companies**. |

---

## 8. Known Limitations & Verification Status

This manual reflects `origin/dev` at baseline `decfe04` (including PRs `#320`–`#379`). It documents implemented repository behavior and does not establish live cloud dashboard values or completed human UAT on production environments.

| Area | Current limitation on `origin/dev` | User / operator action |
| :--- | :--- | :--- |
| Directory search | Selecting a Customer, Supplier, or Driver from `Ctrl+K` Global Search opens the directory page without auto-opening that entry's modal. | Locate the item inside the destination directory table. |
| Temporary access modal | **Copy Request Details** copies request details locally to clipboard without backend email delivery. | Send the copied request details directly to a System Administrator. |
| Email delivery logs | `SENT` indicates transport acceptance by Graph/SMTP (`MOCKED` indicates terminal-only logging; `SKIPPED` indicates missing/unmapped active recipient). | Confirm directly with the recipient or inspect **Admin → Integrations** when live email delivery is critical. |
| Microsoft SSO & Graph tenant | Live Azure AD / Entra app credentials and consent wait on Microgenesis IT handoff. | Use email/password login and verify `MAIL_PROVIDER` settings until IT credentials are provisioned. |

**Documentation verification:** Verified against repository source files at `origin/dev` (`decfe04`), regenerated `docs/USER_MANUALS.docx` via `node scripts/export-user-manual.cjs`, inspected extracted `.docx` XML contents, verified internal markdown links and anchors, and passed strict client/server TypeScript checks.
