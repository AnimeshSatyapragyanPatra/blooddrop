# Demo runbook

Twelve minutes, two browser windows, one terminal. Everything below runs on the
built-in mock database, so there is no Supabase project to go down and no
network call that can fail in front of an audience.

---

## Before you walk in

Run this once, the night before, and once again an hour before:

```bash
npm run demo
```

It plays the entire story against the real API in about thirty seconds and
prints the real numbers. If it finishes with **Dry run complete**, the project
works. If the live click-through then goes wrong on the day, run it again on
the projector and talk over it — it is the same demonstration, just told by the
terminal, and nothing in it is staged.

Then start the app:

```bash
npm run reset:data
```

```bash
npm run dev
```

- App: <http://localhost:5174> · API: <http://localhost:5065>
- Reset gives you a known board: 15 donors, two live requests, nobody has
  answered yet. Do this before every run-through, including the real one.

**Set up two windows side by side before you start talking.** One signed in as
the hospital, one as the donor. Switching accounts mid-sentence is what makes a
demo feel slow.

| Window | Account | Password |
|---|---|---|
| Left — the hospital | `hospital@blooddrop.test` | `Hospital123!` |
| Right — the donor | `donor@blooddrop.test` | `Donor123!` |
| Third tab, opened in Act 5 | `bloodbank@blooddrop.test` | `Bank123!` |
| Fourth tab, opened in Act 6 | `keerthana@blooddrop.test` | `Keerthana123!` |

Zoom the browser to about 125%. A projector at the back of a hall loses 14px
type.

---

## The twelve minutes

### Act 1 — the problem, 60 seconds. No screen.

Say the problem before you show anything. Someone needs O− at 2am. The family
posts in WhatsApp groups. The message reaches hundreds of people, almost none
of whom can donate — wrong group, too far, donated last month — and the few who
can cannot tell whether anybody else has already said yes.

> "Everyone is shouting and nobody knows who is listening."

### Act 2 — posting a request, 2 minutes. Hospital window.

**Post a request** → A+, 2 units, critical.

Drag the radius slider and let them watch the donor count change.

> "The search is in the database, not in the app — a spatial index, so it stays
> fast with a hundred thousand donors."

Point at the group list before you submit:

> "I asked for A+ and it is alerting O−, O+, A− and A+. That is red-cell
> compatibility, not matching the text of the blood group."

Submit. Show the count of alerts sent.

### Act 3 — the donor answers, 2 minutes. Donor window.

Refresh. The alert is there.

Point at two things **before** they tap anything:

- The patient's name is not shown.
- The hospital's number reads `+91 ••••• ••210`.

Tap **Available**. The number appears.

> "Masked on the server, not hidden in the page — the browser never received
> it. And the hospital has just been told who looked at their number."

Switch to the hospital window. The board now reads *1 available, 9 awaiting*.

> "That is the whole point. Silence is a number now, not a mystery."

### Act 4 — booking and the money, 2 minutes. Donor window.

**Book a slot.** Pick the recommended blood bank, read its reasons aloud.

Before confirming, stop on the price:

| Line | Who gets it |
|---|---|
| Processing fee | The licensed blood bank — collecting, testing, typing, storing |
| BloodDrop fee | Us, for running the service |
| Paid to the donor | **₹0.00** |

> "Paying someone for their blood is illegal in India — the 1996 *Common Cause*
> judgment, and the rules define a professional donor as one who gives blood
> for consideration in cash **or kind**. So there is no column in the database
> in which an amount payable to a donor could be written. It is not a rule we
> remember to apply; it is a shape the schema does not have."

### Act 5 — confirmation, 90 seconds. Blood bank tab.

Sign in as the blood bank. The booking is in their queue with the donor's real
name and number — they need both to identify who walked in.

Mark it **completed**.

Back in the donor window: the 90-day clock has reset, they have dropped out of
matching automatically, and they have earned ₹200 of credit.

> "The hospital cannot record this and neither can the donor. Only the people
> who were in the room."

### Act 6 — the credit, 2 minutes. Donor window, then Keerthana's.

The donor who just gave blood now needs some themselves. In the donor window,
**Post a request** — 1 unit, their own hospital, anything will do.

Switch to Keerthana's tab, accept it, and book a slot. (A requester cannot
answer their own request, which is itself worth pointing out.)

Back in the donor's window: **Billing & credit**. The outstanding charge reads

```
Blood bank ₹1,150.00 + BloodDrop ₹57.50 − credit ₹57.50
```

(The exact figures follow whichever blood bank they pick — what matters is
which of the two lines the credit came off.)

> "Their credit came off *our* fee and only our fee. The blood bank is paid in
> full either way. That is what keeps it a discount on our service rather than
> payment for blood — which is the thing the law is actually about."

### Act 7 — billing, 2 minutes. Hospital window → **Billing**.

> "This is a demo gateway. No keys, no account, no real money, and the app says
> so on the page rather than hiding it."

Choose **Institution**. At the checkout, press **Declined by the issuer** first.

> "A payment screen that can only succeed has not been tested."

The plan stays inactive. Now subscribe again and press **Succeeds
immediately**. The plan goes live and the service fee drops to 0%.

If you have a terminal on screen, this is the moment for:

> "And if the gateway sends the same result twice — which real ones do, on a
> flaky network — we settle once. The order id is unique in the database."

### Act 8 — closing, 60 seconds.

```bash
npm run smoke --prefix backend
```

149 assertions against the real API, no browser, in a few seconds. Let it
finish on screen while you say the last line:

> "Everything you have seen is covered by that, including the cases I hope you
> were about to ask about — booking a slot two people want at the same instant,
> a donor answering twice, a requester trying to confirm their own donation."

---

## If something goes wrong

| What happens | What to do |
|---|---|
| A page is blank or stale | Hard refresh (Ctrl+Shift+R). The data is on the server; nothing is lost. |
| "Fetch failed" everywhere | The API died. `npm run dev` again in the terminal — it reseeds in about two seconds. |
| The board shows old answers | You forgot `npm run reset:data`. Say so and reset; it takes five seconds and looks deliberate. |
| Port 5174 or 5065 in use | An old server is still running. Close that terminal and start again. |
| Anything at all, under time pressure | `npm run demo`. Same story, same numbers, thirty seconds, no browser. |

**Do not** demo against the deployed Vercel URL. It needs a live Supabase
project, and a demo that depends on someone else's uptime is a demo that fails
in front of an examiner. Local, offline, every time.

---

## Questions you will be asked, and the shortest true answer

**Why not just use WhatsApp?**
Because a WhatsApp group cannot tell you who is eligible, who is near, or who
has already said yes. This replaces a broadcast with a list.

**How do you know a donor is really that blood group?**
They upload a donor card or lab report and a moderator checks it. There is no
OCR — a machine reading a scan wrongly is worse than not reading it at all.
The decision is kept and the scan is deleted.

**What stops someone harvesting phone numbers?**
Numbers live on the server and are masked in every response. They unlock only
between a donor who accepted and that one requester, and the person whose
number was shown is told who viewed it. There is also a relay, so the two sides
can talk with no number changing hands.

**What if two donors book the last slot at the same moment?**
Each booking holds a numbered seat and (facility, slot, seat) is unique in the
database. Checking the count and then writing cannot work — the two requests
never see each other — so the database decides. There is a test that fires
three bookings at a two-place slot and asserts that exactly two get in.

**Is the payment real?**
No, and deliberately so. The gateway is a driver with a demo implementation;
swapping in Razorpay means writing one file. What is real is the flow: the
amount is computed on the server, the order id is the idempotency key, and the
result is verified before it is believed.

**What is not built?**
Donation certificates, milestone badges, a camp calendar, predictive shortage
alerts, and SMS or WhatsApp delivery. The seams are in place for all of them.
Say this plainly — a list of honest gaps reads better than a claim to have
finished everything.
