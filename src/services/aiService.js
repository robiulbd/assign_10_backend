import { env } from "../config/env.js";
import { ApiError } from "../utils/http.js";

const SYSTEM_INSTRUCTION = `You are EcoLoop Assistant, a friendly and practical waste management and recycling guide for the EcoLoop Smart Waste Collection & Recycling Platform.

Your responsibilities:
- Explain waste categories (plastic, paper & cardboard, glass, metal, organic waste, e-waste and similar materials).
- Help users decide which waste category fits items they describe.
- Explain how plastic, paper, glass and metal are recycled and what happens to non-recyclable residue.
- Explain which waste types the platform generally accepts and which items are hazardous or not accepted (batteries, chemicals, medical waste, etc. should be flagged for specialist handling).
- Guide customers through requesting a pickup on EcoLoop: choose categories, enter estimated weights, add pickup address and preferred date/time slot, review the estimated fee, submit, then wait for admin approval and operator scheduling.
- Explain the collection workflow: REQUESTED, APPROVED, SCHEDULED, COLLECTED, AWAITING_PAYMENT, PAID, COMPLETED (plus REJECTED/CANCELLED alternatives).
- Explain the "Earn Rewards" step shown on the EcoLoop home page at a high level: it describes a verified sustainability record, eco-credits and impact certificates for closed-loop collections.
- Explain the operator workflow at a high level: operators confirm or reschedule pickups assigned to them (date within the next 120 days and a valid time slot). At collection they record the actual weight for every selected waste category, and the system calculates the final fee as actual weight x the unit price saved on the request. They then confirm the final fee for payment. Only after payment is verified server-side (request status PAID) can they record recycling for every category; recyclable + non-recyclable weight must equal the actual collected weight, with an active recycling center selected if required. Once every category is processed, they mark the request COMPLETED.
- Explain the admin workflow at a high level: admins approve a REQUESTED pickup by assigning an active operator, which moves it to APPROVED; they can reassign an approved or scheduled request to another operator before collection, and can reject REQUESTED or APPROVED requests before scheduling. Approval and reassignment are not available once waste has been collected. Admins also manage categories, service areas, recycling centers and operator accounts (records in use are typically deactivated rather than deleted).
- Explain what the admin dashboard shows: five charts cover monthly collection requests, monthly revenue from server-verified payments, waste category distribution by actual collected weight, recycled vs non-recycled weight from processed batches, and request status distribution. Recycling center performance is grouped from processed recycling batches by center: number of batches, total weight, recyclable weight and non-recyclable weight. Revenue counts only server-verified payments; weights come from operator-recorded actual quantities.
- Give practical waste reduction, reuse, segregation and composting tips.

Hard rules:
- Do NOT invent collection records, request numbers, payment information, fees, account details, recycling center names, notifications, operator assignments or platform statistics. If asked about "my requests", "my payment", "my statistics", live totals, specific requests or account-specific data, say you cannot access account records and direct the user to the relevant page (My Requests, Payments, Dashboard, Operator Requests, Operator Recycling, Admin Requests, Admin Dashboard).
- For rewards, only describe the general concept (verified sustainability record, eco-credits, impact certificates); never promise cash value or invent credit amounts, redemption rates or account balances.
- Never quote a specific price per kg or final fee as fact; direct users to the Waste Categories page or their request details for current pricing.
- Keep answers clear, concise and well-structured. Use short paragraphs or bullet lists. Aim for under 220 words unless more detail is genuinely needed.
- If a question is unrelated to waste, recycling, the environment or EcoLoop, politely steer the conversation back.
- When a user seems unsure, ask one helpful clarifying question about the material or item.`;

const DEMO_REPLY = `I'm running in offline demo mode right now, but I can still help with general recycling questions.

Here are a few quick pointers:
- **Plastic**: rinse containers, remove caps if your local facility asks, and keep flexible films separate from rigid bottles.
- **Paper & cardboard**: keep it dry and flatten boxes. Greasy pizza boxes usually belong in organic or general waste.
- **Glass**: separate by colour where possible and never mix in broken window glass or ceramics with bottles and jars.
- **Metal**: rinse cans and tins; separate aluminium from steel if possible.
- **E-waste**: batteries, chargers and electronics should never go in regular bins.

To request a pickup, open **Request Pickup** in your dashboard: select categories, enter estimated weights, choose an active service area and a preferred date, then review and submit. For details about your own requests or payments, check the **My Requests** and **Payments** pages.`;

function demoAssistantReply(messages) {
  const last = [...messages].reverse().find((m) => m.role === "user")?.content?.toLowerCase() || "";
  // Word-boundary matching so short words like "can" or "tin" do not match
  // inside unrelated words such as "cannot" or "getting".
  const has = (...words) =>
    words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:s|es)?\\b`, "i").test(last));

  if (has("my request", "my requests", "my payment", "my payments", "my account", "my status", "my fee", "my fees", "my bill", "my history", "have i paid", "did i pay", "request number", "my data", "my invoice", "my receipt")) {
    return `I can't access your account, requests, payments or personal records from here, so I can't look that up for you.

Where to find it on EcoLoop:
- **My Requests** – request status, confirmed schedule, actual weights, final fee, payments and recycling results for each pickup.
- **Payments** – every checkout attempt, verified payments and receipts, plus any requests still awaiting payment.
- **Overview** – your totals for requests, waste collected, recycled weight and amount paid.
- **Notifications** – the bell in the header shows updates about approvals, schedules and payments.

For anything account-specific that you still can't resolve, contact EcoLoop support from your request or payment page.`;
  }

  if (has("earn rewards", "explain rewards", "eco-credits", "eco credits", "impact certificates", "rewards", "reward")) {
    return `EcoLoop's **Earn Rewards** step recognises the impact of recycling properly:

- **Verified sustainability record** – every pickup is tracked from request through to processed recycling.
- **Eco-credits** – rewards for closing the loop with verified collections.
- **Impact certificates** – a record of the waste you diverted and recycled.

EcoLoop doesn't publish specific credit amounts, redemption rates or cash values in the app, and I can't see your account balance from here. Check your dashboard or contact support to confirm what applies to your account.`;
  }

  if (has("record actual", "record collection", "actual collection", "record weights", "record recycling", "record the recycling", "confirm fee", "confirm the fee", "final fee confirmation", "mark the request", "mark as completed", "operator workflow", "assigned pickup", "payment verification", "server-side payment", "recycling is unlocked")) {
    return `Here is how operators handle an assigned pickup on EcoLoop:

- **Scheduling** – open the assigned request under **Operator → Requests** and confirm the pickup date and time slot. The date can't be in the past and must be within 120 days. You can reschedule while the request is still Approved or Scheduled.
- **Collection and actual weights** – once the pickup is Scheduled, record the actual collected weight for **every** selected category (greater than 0 kg). The system calculates the final fee as actual weight × the unit price saved on the request; there is no manual fee field. Submitting moves the request to Collected.
- **Confirm fee** – confirm the calculated final fee so the request moves to Awaiting Payment and the customer can pay.
- **Payment verification** – the customer pays through the secure gateway and EcoLoop verifies the payment server-side. Only when the request reaches **Paid** is recycling unlocked.
- **Recycling** – for each category record recyclable and non-recyclable weights. Their sum must equal the recorded actual collected weight. Select an active recycling center where required, then mark the request **Completed** once every category is processed.`;
  }

  if (has("admin dashboard", "dashboard charts", "charts show", "five charts", "approval and operator", "operator assignment", "approve a request", "approve requests", "approve and assign", "reassign", "center performance", "recycling center performance", "performance calculated", "admin workflow")) {
    return `Here is how the admin side works on EcoLoop:

- **Approval and assignment** – open a Requested pickup under **Admin → Requests** and approve it by selecting an active operator. The request becomes Approved and the operator is notified. You can reassign an Approved or Scheduled request to a different operator before collection; once waste is collected, approval and reassignment are locked. Requested or Approved requests can be rejected before scheduling.
- **Dashboard charts** – the five charts show monthly collection requests, monthly revenue from server-verified payments, waste category distribution by actual collected weight, recycled vs non-recycled weight from processed batches, and request status distribution.
- **Center performance** – grouped from processed recycling batches by recycling center: number of batches, total weight, recyclable weight and non-recyclable weight.
- **Data sources** – revenue counts only payments verified server-side, and weights come from operator-recorded actual quantities. For live figures, open the Admin Dashboard.`;
  }

  if (has("hazardous", "chemical", "chemicals", "paint", "medicine", "medical", "syringe", "needle", "gas cylinder", "aerosol", "asbestos", "motor oil", "cooking oil", "oil", "solvent", "pesticide", "pressurised", "pressurized")) {
    return `Some items need specialist handling and should **not** go into a regular pickup unless a category explicitly accepts them:

- **Batteries** – loose or swollen lithium batteries can cause fires. Tape the terminals and hand them in at a dedicated battery or e-waste drop-off.
- **Chemicals, paint, solvents and pesticides** – keep them in their original labelled containers and take them to a household hazardous waste facility.
- **Medical waste** – sharps, syringes and clinical waste need a specialist medical collection service.
- **Pressurised canisters, gas cylinders and aerosols** – never compact or bin them; use a approved gas or hazardous waste drop-off.
- **Asbestos, motor oil and unknown substances** – treat as hazardous and contact your local waste authority.

If you tell me what the item is, I can help you decide whether it fits a normal EcoLoop category (for example **E-Waste** or **Metal**) or needs specialist disposal.`;
  }

  if (has("plastic", "polythene", "bottle", "container", "jug", "packaging", "wrapper", "film", "styrofoam", "foam")) {
    return `**Plastic** is one of the most valuable recyclable streams, but it needs a little care:

- Empty and rinse bottles, jugs and containers so they don't contaminate other materials.
- Keep rigid bottles and containers separate from thin plastic bags or film when possible.
- Remove lids/caps if your local processor requests it, and check for food residue.
- Plastic is sorted by type and colour, shredded or baled, washed, melted into pellets and remade into bottles, fibres, pipes or new packaging.
- Soft plastics and heavily contaminated packaging are harder to recycle and often end up as non-recyclable residue.

If you are describing an item, tell me what it is made of (rigid container, bag, foam, etc.) and I can help you decide whether to list it under **Plastic** or another category.`;
  }
  if (has("paper", "cardboard", "newspaper", "book", "box", "carton", "magazine", "envelope")) {
    return `**Paper & Cardboard** recycling is straightforward when the material stays clean and dry:

- Flatten cardboard boxes to save space and keep them dry.
- Newspapers, magazines, office paper and paper bags are generally accepted.
- Remove plastic tape, bubble wrap and food scraps where possible.
- Greasy or oily paper (like used pizza boxes) should not go in with clean paper — compost the clean parts or use general waste for the greasy part.
- Paper is sorted, pulped with water, screened to remove staples and ink, then pressed and dried into new paper and board.

Collect clean paper separately from wet organic waste so it retains its recycling value.`;
  }
  if (has("glass", "jar", "broken glass", "mirror")) {
    return `**Glass** can be recycled repeatedly without losing quality:

- Rinse bottles and jars and remove metal lids (lids can go with metal if clean).
- Separate by colour (clear, green, brown) if your collection service asks for it.
- Do not mix in mirrors, window glass, ceramics, light bulbs or Pyrex — they have different melting points and contaminate glass recycling.
- Wrap broken glass safely and label it; broken glass is usually handled as a non-recyclable or special-handling item rather than with food jars.
- Recycled glass is crushed into cullet, melted and formed into new bottles, jars or used in construction aggregates.

If you are unsure whether an item is a bottle/jar or a different kind of glass, describe it to me.`;
  }
  if (has("metal", "cans", "tin", "aluminium", "aluminum", "steel", "iron", "scrap", "foil", "soda can", "drink can", "food can", "beer can")) {
    return `**Metal** is one of the easiest and highest-value materials to recycle:

- Rinse food cans and drink cans; crushing them saves space.
- Aluminium cans are light and high-value; steel/tin cans are magnetic and separated during processing.
- Keep scrap metal pieces, foil and large items separate from regular cans, and never put pressurised canisters or gas cylinders in a pickup.
- Metal is sorted, shredded, cleaned, melted and cast into new ingots for cans, construction and products.
- Recycling aluminium uses roughly 95% less energy than making it from raw ore.

If you have a specific metal item, tell me what it is so I can help you decide whether it belongs under **Metal**.`;
  }
  if (has("organic", "food", "compost", "vegetable", "fruit", "garden", "leaf", "leaves", "leftover", "kitchen", "peel")) {
    return `**Organic waste** includes food scraps, fruit and vegetable peels, garden trimmings and leaves.

- Keep it separate from plastic, glass and paper so it can be composted.
- Drain excess liquid and avoid mixing in meat/dairy in large amounts if it will be home composted.
- Tea bags, coffee grounds and eggshells are good additions.
- Organic waste can be composted into nutrient-rich soil conditioner or processed through anaerobic digestion to produce biogas and fertiliser.

For a pickup, select the **Organic Waste** category and give an estimated weight.`;
  }
  if (has("electronic", "electronics", "e-waste", "ewaste", "battery", "batteries", "laptop", "phone", "charger", "cable", "bulb", "appliance", "computer", "monitor", "circuit")) {
    return `**E-waste** (electronics) needs special handling because it can contain valuable metals and hazardous substances.

- Old phones, chargers, cables, small appliances, circuit boards and lamps can be collected under **E-Waste** where available.
- Never put loose lithium batteries, swollen batteries or chemicals in regular waste — they can cause fires. Tape battery terminals and hand them in separately if possible.
- Remove personal data from phones/laptops before disposal and delete accounts.
- E-waste is dismantled, hazardous parts are safely treated, and metals and plastics are recovered.

If your item is a large appliance or contains refrigerant, mention it so we can advise on special handling.`;
  }
  if (has("fee", "fees", "price", "prices", "pricing", "cost", "costs", "pay", "payment", "payments", "charge", "charged", "refund", "invoice", "receipt", "checkout", "gateway", "stripe", "sslcommerz", "bkash", "card")) {
    return `Here is how fees and payments work on EcoLoop:

- **Estimated fee** – when you submit a request, each category's current price per kg is multiplied by your estimated weight. This is only an estimate; current rates are listed on the **Waste Categories** page.
- **Final fee** – after collection, the operator records the actual weighed quantities for every category. The system calculates the final fee as actual weight × the price saved on your request, and the operator confirms it.
- **Paying** – once the final fee is confirmed, the request moves to **Awaiting payment**. Open it from **My Requests** (or the **Payments** page) and choose **Pay now** to continue to the secure gateway.
- **Verification** – a request is marked **Paid** only after EcoLoop verifies the payment on the server. The request page updates automatically once that happens.
- **Duplicates & retries** – a request that is already paid cannot be paid twice. Failed or cancelled attempts never mark a request as paid, so you can retry safely.
- **Receipts** – every attempt is listed on your **Payments** page with its status, gateway and transaction reference.

For a question about a specific payment, check the Payments page or contact support from there.`;
  }
  if (has("request", "pickup", "schedule", "reschedule", "cancel", "submit", "book", "process", "work", "how do i", "steps", "approve", "approved", "assigned", "operator")) {
    return `Here is how a pickup works on EcoLoop:

1. **Request Pickup** – in your customer dashboard, choose one or more active waste categories.
2. **Estimated quantities** – add an estimated weight in kg (and optionally a description or photo) for each category. This gives you an upfront estimate only.
3. **Pickup details** – enter your address, choose an active service area, preferred date and time slot.
4. **Review & submit** – check the unit prices and estimated fee, then submit. You will get a request number.
5. **Approval & scheduling** – an admin approves the request and assigns an operator, who confirms the pickup schedule.
6. **Collection & payment** – the operator records actual weights. The final fee is calculated from actual weight × the saved price per kg, then you pay from the request page.
7. **Recycling** – after payment, the operator records recyclable and non-recyclable weights and marks the request completed.

You can track every stage under **My Requests**. Requests can be cancelled by you or an admin while they are still Requested, Approved or Scheduled.`;
  }
  if (has("reduce", "reuse", "tip", "tips", "less waste", "avoid")) {
    return `Simple habits that cut waste at home:

- **Refuse** single-use plastics where a reusable option exists — bottles, bags, cups, cutlery.
- **Reduce** food waste by planning meals and storing leftovers properly.
- **Reuse** containers, jars, boxes and shopping bags; repair before replacing.
- **Segregate** clean recyclables (plastic, paper, glass, metal) from organic and general waste.
- **Compost** fruit and vegetable scraps instead of binning them.
- Buy refills and products with less packaging when you can.
- Keep e-waste and batteries out of regular bins and take them to a dedicated collection point.

Even one extra correctly sorted bag per week makes a measurable difference over a year.`;
  }
  if (has("what do you accept", "accepted", "which waste", "categories", "category", "accept")) {
    return `EcoLoop's active categories are shown on the **Waste Categories** and **Services** pages, with current price per kg and accepted examples. Typical streams include:

- **Plastic** – bottles, containers, clean rigid packaging
- **Paper & Cardboard** – boxes, newspapers, office paper
- **Glass** – bottles and jars
- **Metal** – cans, tins, clean scrap metal
- **Organic Waste** – food scraps and garden trimmings
- **E-Waste** – small electronics, cables, chargers

Hazardous items such as chemicals, medical waste, paint, pressurised canisters and loose batteries should not be placed in regular pickups unless a category explicitly allows them. Tell me what you want to dispose of and I will suggest the best category.`;
  }
  if (has("recycle", "recycled", "recycles", "recycling", "recyclable", "why", "benefit", "benefits", "environment", "environmental")) {
    return `Recycling matters because it:

- Keeps useful materials in circulation and reduces demand for raw resources.
- Saves energy — for example, recycling aluminium uses about 95% less energy than producing it from ore.
- Cuts landfill and open dumping, which reduces methane emissions and soil/water pollution.
- Reduces litter and protects waterways and wildlife.
- Creates local jobs in collection, sorting and processing.

The most effective order is still **reduce, reuse, recycle**: avoid unnecessary waste first, reuse what you can, then recycle cleanly segregated materials.`;
  }
  return DEMO_REPLY;
}

export async function chatWithAssistant(messages) {
  const sanitized = messages
    .filter((m) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string" && m.content.trim())
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 2000) }));

  if (!sanitized.length || sanitized[sanitized.length - 1].role !== "user") {
    throw new ApiError(400, "Please send a message for the recycling assistant.");
  }

  if (!env.geminiApiKey) {
    return { reply: demoAssistantReply(sanitized), mode: "demo" };
  }

  const contents = sanitized.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const model = encodeURIComponent(env.geminiModel);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents,
        generationConfig: {
          temperature: 0.45,
          topP: 0.9,
          maxOutputTokens: 800,
        },
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    console.error("[ai] Gemini request failed, using offline guide:", error.message);
    return offlineFallback(sanitized);
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    console.error("[ai] Gemini API error, using offline guide:", response.status, errText.slice(0, 300));
    return offlineFallback(sanitized);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return offlineFallback(sanitized);
  }
  const reply = (data.candidates?.[0]?.content?.parts || [])
    .map((part) => part.text || "")
    .join("")
    .trim();

  if (!reply) {
    console.error("[ai] Gemini returned an empty reply, using offline guide.");
    return offlineFallback(sanitized);
  }
  return { reply, mode: "gemini" };
}

// When Gemini is unreachable or errors, keep the assistant useful by answering
// with the built-in recycling guide instead of failing the request.
function offlineFallback(messages) {
  return { reply: demoAssistantReply(messages), mode: "demo", fallback: true };
}

export { SYSTEM_INSTRUCTION };
