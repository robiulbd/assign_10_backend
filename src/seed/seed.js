import { env } from "../config/env.js";
import {
  Area,
  Category,
  CollectionRequest,
  Notification,
  Payment,
  RecyclingCenter,
  User,
} from "../models/index.js";
import { roundMoney, roundWeight } from "../utils/http.js";

function atTime(date, hours = 10, minutes = 0) {
  const d = new Date(date);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

function daysAgo(n, hour = 10) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return atTime(d, hour);
}

function daysFromNow(n, hour = 10) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return atTime(d, hour);
}

function monthsAgo(months, day = 10, hour = 10) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - months);
  d.setDate(Math.min(day, 26));
  return atTime(d, hour);
}

function addHours(date, h) {
  return new Date(new Date(date).getTime() + h * 60 * 60 * 1000);
}

function addDays(date, days) {
  return new Date(new Date(date).getTime() + days * 24 * 60 * 60 * 1000);
}

async function ensureAccount(auth, { name, email, password, phone, role, image = "" }) {
  const normalized = email.toLowerCase();
  let user = await User.findOne({ email: normalized });
  if (!user) {
    let result;
    try {
      result = await auth.api.signUpEmail({ body: { name, email: normalized, password, phone } });
    } catch (error) {
      user = await User.findOne({ email: normalized });
      if (!user) {
        throw new Error(`Seed signup failed for ${normalized}: ${error?.body?.message || error?.message}`);
      }
    }
    if (!user && result?.user?.id) {
      user = await User.findByIdAndUpdate(
        result.user.id,
        { $set: { role, phone, isActive: true, name, image } },
        { returnDocument: "after" }
      );
    }
  } else {
    await User.updateOne(
      { _id: user._id },
      { $set: { role, phone, isActive: true, name, ...(image ? { image } : {}) } }
    );
    user = await User.findById(user._id);
  }
  return user;
}

export async function ensureAdminAccount(auth) {
  return ensureAccount(auth, {
    name: env.adminName,
    email: env.adminEmail,
    password: env.adminPassword,
    phone: env.adminPhone,
    role: "admin",
  });
}

export async function seedDatabase(auth, { force = false } = {}) {
  const admin = await ensureAdminAccount(auth);
  const existingCategories = await Category.countDocuments();
  if (existingCategories > 0 && !force) {
    return { seeded: false, adminEmail: admin.email };
  }

  if (force) {
    await Promise.all([
      Category.deleteMany({}),
      Area.deleteMany({}),
      RecyclingCenter.deleteMany({}),
      CollectionRequest.deleteMany({}),
      Payment.deleteMany({}),
      Notification.deleteMany({}),
    ]);
  }

  const operator1 = await ensureAccount(auth, {
    name: "Rafiq Hasan",
    email: "operator@ecoloop.local",
    password: "Operator@12345",
    phone: "+1 555 0101",
    role: "operator",
  });
  const operator2 = await ensureAccount(auth, {
    name: "Nadia Islam",
    email: "operator2@ecoloop.local",
    password: "Operator@12345",
    phone: "+1 555 0102",
    role: "operator",
  });
  const customer1 = await ensureAccount(auth, {
    name: "Jordan Miller",
    email: "customer@ecoloop.local",
    password: "Customer@12345",
    phone: "+1 555 0201",
    role: "customer",
  });
  const customer2 = await ensureAccount(auth, {
    name: "Ayesha Rahman",
    email: "ayesha@ecoloop.local",
    password: "Customer@12345",
    phone: "+1 555 0202",
    role: "customer",
  });
  const customer3 = await ensureAccount(auth, {
    name: "Marcus Lee",
    email: "marcus@ecoloop.local",
    password: "Customer@12345",
    phone: "+1 555 0203",
    role: "customer",
  });
  const customer4 = await ensureAccount(auth, {
    name: "Sofia Patel",
    email: "sofia@ecoloop.local",
    password: "Customer@12345",
    phone: "+1 555 0204",
    role: "customer",
  });

  const categoryDefs = [
    {
      name: "Plastic",
      slug: "plastic",
      description: "Clean bottles, containers and rigid plastic packaging sorted for mechanical recycling.",
      image: "/static/seed/plastic.svg",
      pricePerKg: 1.2,
      acceptedWaste: ["PET bottles", "HDPE containers", "Plastic jugs", "Rigid food containers", "Clean plastic caps"],
    },
    {
      name: "Paper & Cardboard",
      slug: "paper-cardboard",
      description: "Dry paper, newspapers and flattened cardboard boxes ready to be pulped into new paper products.",
      image: "/static/seed/paper.svg",
      pricePerKg: 0.65,
      acceptedWaste: ["Cardboard boxes", "Newspapers", "Office paper", "Magazines", "Paper bags"],
    },
    {
      name: "Glass",
      slug: "glass",
      description: "Rinse bottles and jars separated for cullet processing and remanufacturing.",
      image: "/static/seed/glass.svg",
      pricePerKg: 0.8,
      acceptedWaste: ["Glass bottles", "Food jars", "Beverage bottles", "Cosmetic jars"],
    },
    {
      name: "Metal",
      slug: "metal",
      description: "Rinsed cans, tins and clean scrap metal with high recovery value.",
      image: "/static/seed/metal.svg",
      pricePerKg: 1.75,
      acceptedWaste: ["Aluminium cans", "Steel food tins", "Clean foil", "Small scrap metal", "Bottle caps"],
    },
    {
      name: "Organic Waste",
      slug: "organic-waste",
      description: "Food scraps and garden trimmings diverted from landfill into compost and soil conditioner.",
      image: "/static/seed/organic.svg",
      pricePerKg: 0.45,
      acceptedWaste: ["Fruit and vegetable peels", "Garden trimmings", "Leaves", "Coffee grounds", "Eggshells"],
    },
    {
      name: "E-Waste",
      slug: "e-waste",
      description: "Small electronics and accessories dismantled safely to recover metals and treat hazardous parts.",
      image: "/static/seed/ewaste.svg",
      pricePerKg: 2.4,
      acceptedWaste: ["Old phones", "Chargers and cables", "Small appliances", "Circuit boards", "Laptop accessories"],
    },
  ];
  const categories = await Category.insertMany(categoryDefs);
  const cat = Object.fromEntries(categories.map((c) => [c.slug, c]));

  const areaDefs = [
    { name: "Greenway Park", city: "Austin", description: "Central Austin neighbourhood with curbside and driveway pickup.", active: true },
    { name: "Riverside District", city: "Austin", description: "Riverfront homes and small businesses along the east bank.", active: true },
    { name: "Northgate", city: "Austin", description: "Northern residential district and apartment communities.", active: true },
    { name: "Harbor Point", city: "Seattle", description: "Waterfront apartments and commercial blocks.", active: true },
    { name: "Cedar Hills", city: "Portland", description: "Suburban streets and community gardens across the hills.", active: true },
  ];
  const areas = await Area.insertMany(areaDefs);
  const area = Object.fromEntries(areas.map((a) => [a.name, a]));

  const centers = await RecyclingCenter.insertMany([
    {
      name: "GreenLoop Materials Recovery",
      city: "Austin",
      address: "420 Reclaim Way, Austin, TX",
      description: "Sorts mixed recyclables and processes plastic, paper and metal streams.",
      active: true,
    },
    {
      name: "CirclePure Glass Works",
      city: "Austin",
      address: "88 Furnace Road, Austin, TX",
      description: "Dedicated glass cullet processor supplying bottle manufacturers.",
      active: true,
    },
    {
      name: "Evergreen Compost Collective",
      city: "Portland",
      address: "12 Orchard Lane, Portland, OR",
      description: "Community composting site turning organic waste into soil conditioner.",
      active: true,
    },
    {
      name: "VoltSafe E-Waste Facility",
      city: "Seattle",
      address: "310 Circuit Avenue, Seattle, WA",
      description: "Certified e-waste dismantling and metals recovery facility.",
      active: true,
    },
  ]);
  const center = Object.fromEntries(centers.map((c) => [c.name, c]));

  function makeCategory(slug, estimatedWeight, actualWeight, description = "") {
    const c = cat[slug];
    return {
      categoryId: String(c._id),
      name: c.name,
      slug: c.slug,
      image: c.image,
      unitPrice: c.pricePerKg,
      estimatedWeight,
      actualWeight,
      wasteDescription: description,
      wasteImage: "",
    };
  }

  const requestDefs = [
    {
      key: "001",
      customer: customer2,
      operator: operator1,
      status: "COMPLETED",
      areaName: "Greenway Park",
      address: "42 Maple Grove Avenue, Austin, TX 78701",
      createdAt: monthsAgo(4, 8),
      items: [["plastic", 20, 22], ["paper-cardboard", 15, 14]],
      stepHours: 3,
      scheduledAt: addHours(monthsAgo(4, 8), 30),
      collectedAt: addHours(monthsAgo(4, 8), 52),
      paidAt: addHours(monthsAgo(4, 8), 58),
      completedAt: addHours(monthsAgo(4, 8), 96),
      recycling: { plastic: [17.5, 4.5, "GreenLoop Materials Recovery", "Bottles sorted, washed and baled."], "paper-cardboard": [11.5, 2.5, "GreenLoop Materials Recovery", "Clean cardboard pulped."] },
    },
    {
      key: "002",
      customer: customer3,
      operator: operator1,
      status: "COMPLETED",
      areaName: "Riverside District",
      address: "18 Riverbend Court, Austin, TX 78741",
      createdAt: monthsAgo(3, 12),
      items: [["metal", 12, 11.5], ["glass", 18, 19]],
      stepHours: 3,
      scheduledAt: addHours(monthsAgo(3, 12), 28),
      collectedAt: addHours(monthsAgo(3, 12), 52),
      paidAt: addHours(monthsAgo(3, 12), 56),
      completedAt: addHours(monthsAgo(3, 12), 100),
      recycling: { metal: [10.2, 1.3, "GreenLoop Materials Recovery", "Aluminium and steel separated."], glass: [17.1, 1.9, "CirclePure Glass Works", "Colour-sorted cullet."] },
    },
    {
      key: "003",
      customer: customer1,
      operator: operator1,
      status: "COMPLETED",
      areaName: "Northgate",
      address: "77 Lantern Street, Austin, TX 78753",
      createdAt: monthsAgo(2, 9),
      items: [["e-waste", 8, 7.2], ["plastic", 10, 9.5]],
      stepHours: 2,
      scheduledAt: addHours(monthsAgo(2, 9), 28),
      collectedAt: addHours(monthsAgo(2, 9), 50),
      paidAt: addHours(monthsAgo(2, 9), 55),
      completedAt: addHours(monthsAgo(2, 9), 102),
      recycling: { "e-waste": [5.8, 1.4, "VoltSafe E-Waste Facility", "Batteries isolated; metals recovered."], plastic: [8.1, 1.4, "GreenLoop Materials Recovery", "Rigid containers shredded."] },
    },
    {
      key: "004",
      customer: customer4,
      operator: operator2,
      status: "COMPLETED",
      areaName: "Cedar Hills",
      address: "9 Orchard View Lane, Portland, OR 97219",
      createdAt: monthsAgo(1, 10),
      items: [["organic-waste", 25, 24], ["paper-cardboard", 20, 21]],
      stepHours: 4,
      scheduledAt: addHours(monthsAgo(1, 10), 32),
      collectedAt: addHours(monthsAgo(1, 10), 54),
      paidAt: addHours(monthsAgo(1, 10), 60),
      completedAt: addHours(monthsAgo(1, 10), 110),
      recycling: { "organic-waste": [21, 3, "Evergreen Compost Collective", "Composted with garden trimmings."], "paper-cardboard": [18.5, 2.5, "Evergreen Compost Collective", "Dry cardboard pulped."] },
    },
    {
      key: "005",
      customer: customer2,
      operator: operator1,
      status: "COMPLETED",
      areaName: "Greenway Park",
      address: "150 Willow Bend, Austin, TX 78705",
      createdAt: daysAgo(16, 9),
      items: [["plastic", 30, 28], ["metal", 8, 8.2], ["paper-cardboard", 10, 9]],
      stepHours: 3,
      scheduledAt: daysAgo(14, 10),
      collectedAt: daysAgo(13, 12),
      paidAt: daysAgo(13, 16),
      completedAt: daysAgo(11, 15),
      recycling: { plastic: [22, 6, "GreenLoop Materials Recovery", "Mixed rigid plastic sorted by polymer."], metal: [7.3, 0.9, "GreenLoop Materials Recovery", "Cans baled for smelting."], "paper-cardboard": [8, 1, "GreenLoop Materials Recovery", "Paper pulped."] },
    },
    {
      key: "006",
      customer: customer1,
      operator: operator1,
      status: "COMPLETED",
      areaName: "Northgate",
      address: "77 Lantern Street, Austin, TX 78753",
      createdAt: daysAgo(7, 11),
      items: [["glass", 14, 13.5, "Wine bottles and jam jars"], ["metal", 6, 6, "Rinsed food tins"]],
      stepHours: 2,
      scheduledAt: daysAgo(6, 9),
      collectedAt: daysAgo(5, 12),
      paidAt: daysAgo(5, 15),
      completedAt: daysAgo(3, 14),
      recycling: { glass: [12.4, 1.1, "CirclePure Glass Works", "Bottles colour-sorted, jars crushed."], metal: [5.3, 0.7, "GreenLoop Materials Recovery", "Steel tins separated magnetically."] },
    },
    {
      key: "007",
      customer: customer1,
      operator: operator1,
      status: "PAID",
      areaName: "Northgate",
      address: "77 Lantern Street, Austin, TX 78753",
      createdAt: daysAgo(4, 10),
      items: [["plastic", 16, 15.4, "Detergent bottles and milk jugs"], ["e-waste", 4, 3.8, "Old router, cables and two chargers"]],
      stepHours: 2,
      scheduledAt: daysAgo(3, 10),
      collectedAt: daysAgo(2, 13),
      paidAt: daysAgo(2, 17),
      finalFeeConfirmedAt: daysAgo(2, 14),
    },
    {
      key: "008",
      customer: customer1,
      operator: operator1,
      status: "AWAITING_PAYMENT",
      areaName: "Greenway Park",
      address: "77 Lantern Street, Austin, TX 78753",
      createdAt: daysAgo(5, 9),
      items: [["paper-cardboard", 22, 21.5, "Moving boxes, flattened"], ["organic-waste", 12, 12.5, "Fruit peels and garden cuttings"]],
      stepHours: 3,
      scheduledAt: daysAgo(4, 10),
      collectedAt: daysAgo(3, 12),
      finalFeeConfirmedAt: daysAgo(3, 14),
    },
    {
      key: "009",
      customer: customer3,
      operator: operator1,
      status: "COLLECTED",
      areaName: "Riverside District",
      address: "18 Riverbend Court, Austin, TX 78741",
      createdAt: daysAgo(4, 14),
      items: [["metal", 10, 9.4, "Bike parts and food cans"], ["plastic", 8, 8.1, "Plant pots and bottles"]],
      stepHours: 2,
      scheduledAt: daysAgo(2, 11),
      collectedAt: daysAgo(1, 15),
    },
    {
      key: "010",
      customer: customer2,
      operator: operator1,
      status: "SCHEDULED",
      areaName: "Riverside District",
      address: "204 East Bank Road, Austin, TX 78741",
      createdAt: daysAgo(2, 9),
      items: [["plastic", 12, null, "Bottles and food tubs"], ["paper-cardboard", 8, null, "Two flattened boxes"]],
      stepHours: 3,
      scheduledFuture: daysFromNow(2, 10),
    },
    {
      key: "011",
      customer: customer4,
      operator: operator1,
      status: "APPROVED",
      areaName: "Cedar Hills",
      address: "9 Orchard View Lane, Portland, OR 97219",
      createdAt: daysAgo(1, 11),
      items: [["glass", 10, null, "Jars and beverage bottles"], ["organic-waste", 15, null, "Garden trimmings"]],
      stepHours: 2,
    },
    {
      key: "012",
      customer: customer1,
      operator: null,
      status: "REQUESTED",
      areaName: "Northgate",
      address: "77 Lantern Street, Austin, TX 78753",
      createdAt: daysAgo(0, 9),
      items: [["e-waste", 3, null, "Two old phones and a charger"], ["plastic", 5, null, "Cleaning product bottles"]],
      preferredFuture: daysFromNow(3, 10),
      note: "Please ring the side gate bell; bins are behind the garage.",
    },
    {
      key: "013",
      customer: customer4,
      operator: null,
      status: "REQUESTED",
      areaName: "Harbor Point",
      address: "512 Pier Avenue, Seattle, WA 98101",
      createdAt: daysAgo(0, 11),
      items: [["paper-cardboard", 25, null, "Office paper and delivery boxes"]],
      preferredFuture: daysFromNow(4, 14),
    },
    {
      key: "014",
      customer: customer3,
      operator: operator1,
      status: "REJECTED",
      areaName: "Riverside District",
      address: "18 Riverbend Court, Austin, TX 78741",
      createdAt: daysAgo(6, 10),
      items: [["metal", 4, null, "Includes a pressurised camping gas canister"]],
      rejectionReason: "Pressurised gas canisters are hazardous and cannot be accepted in a standard metal pickup.",
    },
    {
      key: "015",
      customer: customer1,
      operator: null,
      status: "CANCELLED",
      areaName: "Northgate",
      address: "77 Lantern Street, Austin, TX 78753",
      createdAt: daysAgo(3, 10),
      items: [["organic-waste", 6, null, "Kitchen scraps"]],
      cancellationReason: "Cancelled by customer – going on holiday.",
    },
  ];

  const createdRequests = [];
  let sequence = 0;

  for (const def of requestDefs) {
    sequence += 1;
    const createdAt = def.createdAt;
    const y = String(createdAt.getFullYear()).slice(-2);
    const mo = String(createdAt.getMonth() + 1).padStart(2, "0");
    const da = String(createdAt.getDate()).padStart(2, "0");
    const requestNumber = `WR-${y}${mo}${da}-S${String(sequence).padStart(3, "0")}`;

    const categories = def.items.map(([slug, estimated, actual, description]) =>
      makeCategory(slug, estimated, actual, description || "")
    );
    const estimatedWeight = roundWeight(categories.reduce((s, c) => s + c.estimatedWeight, 0));
    const estimatedFee = roundMoney(categories.reduce((s, c) => s + c.estimatedWeight * c.unitPrice, 0));
    const hasActual = def.items.some(([, , actual]) => actual !== null && actual !== undefined);
    const finalFee = hasActual
      ? roundMoney(categories.reduce((s, c) => s + (c.actualWeight || 0) * c.unitPrice, 0))
      : null;

    const step = def.stepHours || 3;
    const scheduledAt = def.scheduledAt || def.scheduledFuture || null;
    const collectedAt = def.collectedAt || null;
    const paidAt = def.paidAt || null;
    const completedAt = def.completedAt || null;
    const preferredDate = def.preferredFuture || (scheduledAt ? atTime(scheduledAt, 10) : addDays(createdAt, 3));

    const statusHistory = [];
    statusHistory.push({
      status: "REQUESTED",
      at: createdAt,
      byName: def.customer.name,
      byRole: "customer",
      note: "Collection request submitted by customer.",
    });

    if (def.status === "CANCELLED") {
      statusHistory.push({ status: "CANCELLED", at: addHours(createdAt, 2), byName: def.customer.name, byRole: "customer", note: def.cancellationReason });
    } else if (def.status === "REJECTED") {
      statusHistory.push({ status: "APPROVED", at: addHours(createdAt, 2), byName: admin.name, byRole: "admin", note: `Approved and assigned to operator ${def.operator.name}.` });
      statusHistory.push({ status: "REJECTED", at: addHours(createdAt, 5), byName: admin.name, byRole: "admin", note: def.rejectionReason });
    } else if (def.status !== "REQUESTED") {
      statusHistory.push({ status: "APPROVED", at: addHours(createdAt, step), byName: admin.name, byRole: "admin", note: `Approved and assigned to operator ${def.operator.name}.` });
      if (scheduledAt) {
        statusHistory.push({ status: "SCHEDULED", at: addHours(createdAt, 8), byName: def.operator.name, byRole: "operator", note: `Pickup schedule confirmed for ${atTime(scheduledAt, 10).toDateString()}, 10:00 - 13:00.` });
      }
      if (collectedAt) {
        statusHistory.push({ status: "COLLECTED", at: collectedAt, byName: def.operator.name, byRole: "operator", note: "Actual weights recorded; final fee calculated by backend." });
      }
      if (def.finalFeeConfirmedAt) {
        statusHistory.push({ status: "AWAITING_PAYMENT", at: def.finalFeeConfirmedAt, byName: def.operator.name, byRole: "operator", note: "Final fee confirmed and sent to customer." });
      } else if (["AWAITING_PAYMENT", "PAID", "COMPLETED"].includes(def.status) && collectedAt) {
        statusHistory.push({ status: "AWAITING_PAYMENT", at: addHours(collectedAt, 1), byName: def.operator.name, byRole: "operator", note: "Final fee confirmed and sent to customer." });
      }
      if (paidAt) {
        statusHistory.push({ status: "PAID", at: paidAt, byName: "Payment Gateway", byRole: "system", note: "Payment verified successfully." });
      }
      if (completedAt) {
        statusHistory.push({ status: "COMPLETED", at: completedAt, byName: def.operator.name, byRole: "operator", note: "All waste categories processed and recycling recorded." });
      }
    }

    const recycling = [];
    if (def.recycling) {
      for (const c of categories) {
        const rec = def.recycling[c.slug];
        const ctr = rec ? center[rec[2]] : null;
        recycling.push({
          categoryId: c.categoryId,
          categoryName: c.name,
          actualWeight: c.actualWeight,
          recyclableWeight: rec ? rec[0] : 0,
          nonRecyclableWeight: rec ? rec[1] : c.actualWeight,
          recyclingCenterId: ctr ? String(ctr._id) : "",
          recyclingCenterName: ctr ? ctr.name : "",
          processingStatus: "PROCESSED",
          processingNotes: rec ? rec[3] : "",
          processedAt: completedAt || paidAt || new Date(),
          processedBy: def.operator?.name || "Operator",
        });
      }
    }

    const doc = await CollectionRequest.create({
      requestNumber,
      customerId: String(def.customer._id),
      customer: { name: def.customer.name, email: def.customer.email, phone: def.customer.phone || "" },
      categories,
      pickup: {
        address: def.address,
        areaId: String(area[def.areaName]._id),
        areaName: def.areaName,
        city: area[def.areaName].city,
        preferredDate,
        preferredTimeSlot: "10:00 - 13:00",
        instructions: def.note || "",
      },
      estimatedWeight,
      estimatedFee,
      status: def.status,
      paymentStatus: paidAt ? "PAID" : "UNPAID",
      assignedOperatorId: def.operator ? String(def.operator._id) : null,
      rejectionReason: def.rejectionReason || "",
      cancellationReason: def.cancellationReason || "",
      schedule: scheduledAt ? { date: atTime(scheduledAt, 10), timeSlot: "10:00 - 13:00", confirmedAt: addHours(createdAt, 8) } : {},
      collection: collectedAt
        ? { date: collectedAt, notes: "Waste weighed and loaded at the customer's address.", proofImage: "", recordedAt: collectedAt, recordedBy: def.operator?.name || "Operator" }
        : {},
      finalFee,
      finalFeeConfirmedAt: def.finalFeeConfirmedAt || (["AWAITING_PAYMENT", "PAID", "COMPLETED"].includes(def.status) && collectedAt ? addHours(collectedAt, 1) : null),
      paidPaymentId: paidAt ? `seed_pay_${requestNumber}` : null,
      paidAt: paidAt || null,
      completedAt: completedAt || null,
      cancelledAt: def.status === "CANCELLED" ? addHours(createdAt, 2) : null,
      recycling,
      statusHistory,
    });

    // Preserve historical timestamps for charts and sorting.
    await CollectionRequest.collection.updateOne(
      { _id: doc._id },
      { $set: { createdAt, updatedAt: completedAt || paidAt || collectedAt || createdAt } },
      { timestamps: false }
    );

    if (paidAt) {
      const payment = await Payment.create({
        requestId: doc._id,
        requestNumber,
        customerId: String(def.customer._id),
        transactionId: `seed_pay_${requestNumber}`,
        amount: finalFee,
        currency: env.currency,
        method: "demo",
        gateway: "demo",
        status: "PAID",
        paidAt,
        metadata: { seeded: true },
      });
      await Payment.collection.updateOne(
        { _id: payment._id },
        { $set: { createdAt: paidAt, updatedAt: paidAt } },
        { timestamps: false }
      );
    }

    createdRequests.push(doc);
  }

  const completed = createdRequests.filter((r) => r.status === "COMPLETED");
  const paidAwaiting = createdRequests.find((r) => r.status === "PAID");

  await Notification.insertMany([
    {
      userId: String(customer1._id),
      title: "Final fee ready",
      message: "Final fee for WR request is ready. Review and pay from your request page.",
      type: "awaiting_payment",
      link: `/dashboard/requests/${createdRequests.find((r) => r.status === "AWAITING_PAYMENT")._id}`,
      read: false,
    },
    {
      userId: String(customer1._id),
      title: "Recycling completed",
      message: "Your request was processed and recycling details are now available.",
      type: "recycling_completed",
      link: `/dashboard/requests/${completed.find((r) => String(r.customerId) === String(customer1._id))._id}`,
      read: false,
    },
    {
      userId: String(customer1._id),
      title: "Payment completed",
      message: "Payment verified. The operator will now record recycling for your waste.",
      type: "payment",
      link: `/dashboard/requests/${paidAwaiting._id}`,
      read: true,
    },
    {
      userId: String(operator1._id),
      title: "New request assigned",
      message: "A new collection request in Cedar Hills has been assigned to you.",
      type: "request_assigned",
      link: `/operator/requests/${createdRequests.find((r) => r.status === "APPROVED")._id}`,
      read: false,
    },
    {
      userId: String(operator1._id),
      title: "Payment received",
      message: "A customer payment was verified. Recycling can now be recorded.",
      type: "payment",
      link: `/operator/requests/${paidAwaiting._id}`,
      read: false,
    },
    {
      userId: String(admin._id),
      title: "New collection request",
      message: "Two new customer requests are waiting for review.",
      type: "request_created",
      link: "/admin/requests?status=REQUESTED",
      read: false,
    },
  ]);

  return {
    seeded: true,
    accounts: {
      admin: env.adminEmail,
      operator: "operator@ecoloop.local",
      operator2: "operator2@ecoloop.local",
      customer: "customer@ecoloop.local",
    },
    counts: {
      users: await User.countDocuments(),
      categories: categories.length,
      areas: areas.length,
      centers: centers.length,
      requests: createdRequests.length,
    },
  };
}

/**
 * Idempotent repair for databases seeded by older builds. Runs on every boot
 * once the database is connected and only touches records that break a hard
 * invariant:
 *  - completedAt must be null unless the request is COMPLETED (older seeds set
 *    it for every request, even REQUESTED/SCHEDULED ones).
 *  - SCHEDULED requests must have a concrete schedule and must end their
 *    statusHistory with SCHEDULED (older seeds left `scheduledFuture` rows
 *    without either).
 */
export async function repairLegacyData() {
  const summary = { completedAtCleared: 0, schedulesRepaired: 0, historyRepaired: 0 };

  const cleared = await CollectionRequest.updateMany(
    { status: { $ne: "COMPLETED" }, completedAt: { $ne: null } },
    { $set: { completedAt: null } }
  );
  summary.completedAtCleared = cleared.modifiedCount || 0;

  const now = new Date();
  const scheduled = await CollectionRequest.find({ status: "SCHEDULED" });
  for (const request of scheduled) {
    let changed = false;
    const schedule = request.schedule || {};
    const existingDate = schedule.date ? new Date(schedule.date) : null;
    const hasValidDate = Boolean(existingDate && !Number.isNaN(existingDate.getTime()));
    const existingSlot = String(schedule.timeSlot || "").trim();
    const existingConfirmedAt = schedule.confirmedAt ? new Date(schedule.confirmedAt) : null;
    const hasValidConfirmedAt = Boolean(existingConfirmedAt && !Number.isNaN(existingConfirmedAt.getTime()));

    if (!hasValidDate || !existingSlot) {
      request.schedule = {
        date: hasValidDate ? existingDate : daysFromNow(2, 10),
        timeSlot: existingSlot || "10:00 - 13:00",
        confirmedAt: hasValidConfirmedAt ? existingConfirmedAt : now,
      };
      changed = true;
      summary.schedulesRepaired += 1;
    }

    const history = request.statusHistory || [];
    if (history.at(-1)?.status !== "SCHEDULED") {
      const operator = request.assignedOperatorId
        ? await User.findById(request.assignedOperatorId).select("name").lean()
        : null;
      history.push({
        status: "SCHEDULED",
        at: request.schedule.confirmedAt || now,
        byName: operator?.name || "Operator",
        byRole: "operator",
        note: `Pickup schedule confirmed for ${new Date(request.schedule.date).toDateString()}, ${request.schedule.timeSlot}.`,
      });
      request.statusHistory = history;
      changed = true;
      summary.historyRepaired += 1;
    }

    if (changed) await request.save();
  }

  const total = summary.completedAtCleared + summary.schedulesRepaired + summary.historyRepaired;
  if (total > 0) {
    console.log(
      `[seed] Repaired legacy data: ${summary.completedAtCleared} stray completedAt value(s) cleared, ` +
        `${summary.schedulesRepaired} schedule(s) and ${summary.historyRepaired} status history entr${summary.historyRepaired === 1 ? "y" : "ies"} restored.`
    );
  }
  return summary;
}
