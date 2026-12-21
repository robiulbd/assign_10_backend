import { CollectionRequest, Payment, User } from "../models/index.js";
import { roundMoney, roundWeight } from "../utils/http.js";

const requestWasteExpr = {
  $sum: {
    $map: {
      input: { $ifNull: ["$categories", []] },
      as: "c",
      in: { $ifNull: ["$$c.actualWeight", 0] },
    },
  },
};

const requestEstimatedExpr = {
  $sum: {
    $map: {
      input: { $ifNull: ["$categories", []] },
      as: "c",
      in: { $ifNull: ["$$c.estimatedWeight", 0] },
    },
  },
};

function monthBuckets(count = 6) {
  const now = new Date();
  const buckets = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    buckets.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
      year: d.getUTCFullYear(),
    });
  }
  return buckets;
}

function monthStart(count = 6) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1), 1));
}

function mapStatusCounts(rows = []) {
  const out = {};
  for (const row of rows) out[row._id] = row.count;
  return out;
}

export async function getAdminDashboardData() {
  const months = monthBuckets(6);
  const start = monthStart(6);

  const [totalCustomers, totalOperators, requestAgg, paymentAgg, recentRequests] = await Promise.all([
    User.countDocuments({ role: "customer" }),
    User.countDocuments({ role: "operator" }),
    CollectionRequest.aggregate([
      {
        $facet: {
          totals: [{ $count: "count" }],
          statusCounts: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          monthly: [
            { $match: { createdAt: { $gte: start } } },
            {
              $group: {
                _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                count: { $sum: 1 },
              },
            },
          ],
          wasteByCategory: [
            { $unwind: "$categories" },
            { $match: { "categories.actualWeight": { $gt: 0 } } },
            {
              $group: {
                _id: "$categories.categoryId",
                name: { $first: "$categories.name" },
                weight: { $sum: "$categories.actualWeight" },
                estimatedWeight: { $sum: "$categories.estimatedWeight" },
                requests: { $sum: 1 },
              },
            },
            { $sort: { weight: -1 } },
          ],
          recyclingTotals: [
            { $unwind: "$recycling" },
            { $match: { "recycling.processingStatus": "PROCESSED" } },
            {
              $group: {
                _id: null,
                recyclableWeight: { $sum: "$recycling.recyclableWeight" },
                nonRecyclableWeight: { $sum: "$recycling.nonRecyclableWeight" },
                processedWeight: { $sum: "$recycling.actualWeight" },
                batches: { $sum: 1 },
              },
            },
          ],
          areaStats: [
            {
              $group: {
                _id: {
                  areaId: "$pickup.areaId",
                  areaName: "$pickup.areaName",
                  city: "$pickup.city",
                },
                requests: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
                collectedWeight: { $sum: requestWasteExpr },
                revenue: {
                  $sum: { $cond: [{ $eq: ["$paymentStatus", "PAID"] }, { $ifNull: ["$finalFee", 0] }, 0] },
                },
              },
            },
            { $sort: { requests: -1 } },
          ],
          centerPerformance: [
            { $unwind: "$recycling" },
            { $match: { "recycling.processingStatus": "PROCESSED" } },
            {
              $group: {
                _id: { $ifNull: ["$recycling.recyclingCenterName", ""] },
                batches: { $sum: 1 },
                totalWeight: { $sum: "$recycling.actualWeight" },
                recyclableWeight: { $sum: "$recycling.recyclableWeight" },
                nonRecyclableWeight: { $sum: "$recycling.nonRecyclableWeight" },
              },
            },
            { $sort: { totalWeight: -1 } },
          ],
        },
      },
    ]),
    Payment.aggregate([
      {
        $facet: {
          revenue: [{ $match: { status: "PAID" } }, { $group: { _id: null, total: { $sum: "$amount" } } }],
          monthly: [
            { $match: { status: "PAID", paidAt: { $gte: start } } },
            {
              $group: {
                _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
                total: { $sum: "$amount" },
                count: { $sum: 1 },
              },
            },
          ],
        },
      },
    ]),
    CollectionRequest.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .select("requestNumber customer pickup.areaName status paymentStatus finalFee estimatedFee createdAt")
      .lean(),
  ]);

  const reqFacets = requestAgg[0] || {};
  const payFacets = paymentAgg[0] || {};
  const statusCounts = mapStatusCounts(reqFacets.statusCounts);
  const totalRequests = reqFacets.totals?.[0]?.count || 0;
  const totalWasteCollected = reqFacets.wasteByCategory?.reduce((sum, item) => sum + (item.weight || 0), 0) || 0;
  const recycling = reqFacets.recyclingTotals?.[0] || {
    recyclableWeight: 0,
    nonRecyclableWeight: 0,
    processedWeight: 0,
    batches: 0,
  };
  const totalRevenue = roundMoney(payFacets.revenue?.[0]?.total || 0);
  const monthlyReqMap = Object.fromEntries((reqFacets.monthly || []).map((m) => [m._id, m.count]));
  const monthlyRevMap = Object.fromEntries((payFacets.monthly || []).map((m) => [m._id, m]));

  return {
    summary: {
      totalCustomers,
      totalOperators,
      totalRequests,
      pendingRequests: statusCounts.REQUESTED || 0,
      scheduledPickups: statusCounts.SCHEDULED || 0,
      completedRequests: statusCounts.COMPLETED || 0,
      totalWasteCollected: roundWeight(totalWasteCollected),
      totalRecycledWaste: roundWeight(recycling.recyclableWeight || 0),
      totalNonRecyclableWaste: roundWeight(recycling.nonRecyclableWeight || 0),
      totalRevenue,
    },
    charts: {
      monthlyRequests: months.map((m) => ({ month: m.label, key: m.key, requests: monthlyReqMap[m.key] || 0 })),
      monthlyRevenue: months.map((m) => ({
        month: m.label,
        key: m.key,
        revenue: roundMoney(monthlyRevMap[m.key]?.total || 0),
        payments: monthlyRevMap[m.key]?.count || 0,
      })),
      wasteCategoryDistribution: (reqFacets.wasteByCategory || []).map((item) => ({
        categoryId: item._id,
        name: item.name,
        weight: roundWeight(item.weight || 0),
        requests: item.requests || 0,
      })),
      recycledVsNonRecycled: [
        { name: "Recyclable", value: roundWeight(recycling.recyclableWeight || 0) },
        { name: "Non-recyclable", value: roundWeight(recycling.nonRecyclableWeight || 0) },
      ],
      requestStatusDistribution: Object.entries(statusCounts).map(([status, count]) => ({ status, count })),
    },
    areaStats: (reqFacets.areaStats || []).map((row) => ({
      areaId: row._id?.areaId || "",
      areaName: row._id?.areaName || "Unknown area",
      city: row._id?.city || "",
      requests: row.requests || 0,
      completed: row.completed || 0,
      collectedWeight: roundWeight(row.collectedWeight || 0),
      revenue: roundMoney(row.revenue || 0),
    })),
    centerPerformance: (reqFacets.centerPerformance || []).map((row) => ({
      centerName: row._id || "No center selected",
      batches: row.batches || 0,
      totalWeight: roundWeight(row.totalWeight || 0),
      recyclableWeight: roundWeight(row.recyclableWeight || 0),
      nonRecyclableWeight: roundWeight(row.nonRecyclableWeight || 0),
    })),
    recentRequests: recentRequests.map((r) => ({
      id: String(r._id),
      requestNumber: r.requestNumber,
      customerName: r.customer?.name || "",
      areaName: r.pickup?.areaName || "",
      status: r.status,
      paymentStatus: r.paymentStatus,
      amount: r.finalFee ?? r.estimatedFee ?? 0,
      createdAt: r.createdAt,
    })),
  };
}

export async function getCustomerDashboardData(customerId) {
  const [requestAgg, paidAgg, recentRequests] = await Promise.all([
    CollectionRequest.aggregate([
      { $match: { customerId: String(customerId) } },
      {
        $facet: {
          totals: [{ $count: "count" }],
          statusCounts: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          waste: [{ $group: { _id: null, totalWaste: { $sum: requestWasteExpr } } }],
        },
      },
    ]),
    Payment.aggregate([
      { $match: { customerId: String(customerId), status: "PAID" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    CollectionRequest.find({ customerId: String(customerId) })
      .sort({ createdAt: -1 })
      .limit(5)
      .select("requestNumber categories pickup.areaName status paymentStatus estimatedFee finalFee createdAt pickup.preferredDate")
      .lean(),
  ]);

  const facets = requestAgg[0] || {};
  const statusCounts = mapStatusCounts(facets.statusCounts);
  return {
    summary: {
      totalRequests: facets.totals?.[0]?.count || 0,
      pendingRequests: statusCounts.REQUESTED || 0,
      scheduledPickups: statusCounts.SCHEDULED || 0,
      completedCollections: statusCounts.COMPLETED || 0,
      totalWasteCollected: roundWeight(facets.waste?.[0]?.totalWaste || 0),
      totalAmountPaid: roundMoney(paidAgg[0]?.total || 0),
    },
    statusOverview: Object.entries(statusCounts).map(([status, count]) => ({ status, count })),
    recentRequests: recentRequests.map((r) => ({
      id: String(r._id),
      requestNumber: r.requestNumber,
      categories: (r.categories || []).map((c) => c.name),
      areaName: r.pickup?.areaName || "",
      preferredDate: r.pickup?.preferredDate,
      status: r.status,
      paymentStatus: r.paymentStatus,
      amount: r.finalFee ?? r.estimatedFee ?? 0,
      createdAt: r.createdAt,
    })),
  };
}

export async function getOperatorDashboardData(operatorId) {
  const [requestAgg, recentRequests] = await Promise.all([
    CollectionRequest.aggregate([
      { $match: { assignedOperatorId: String(operatorId) } },
      {
        $facet: {
          totals: [{ $count: "count" }],
          statusCounts: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          waste: [{ $group: { _id: null, totalWaste: { $sum: requestWasteExpr } } }],
          wasteByCategory: [
            { $unwind: "$categories" },
            { $match: { "categories.actualWeight": { $gt: 0 } } },
            {
              $group: {
                _id: "$categories.categoryId",
                name: { $first: "$categories.name" },
                weight: { $sum: "$categories.actualWeight" },
              },
            },
            { $sort: { weight: -1 } },
          ],
        },
      },
    ]),
    CollectionRequest.find({ assignedOperatorId: String(operatorId) })
      .sort({ createdAt: -1 })
      .limit(5)
      .select("requestNumber customer.name pickup.areaName status paymentStatus estimatedWeight createdAt")
      .lean(),
  ]);

  const facets = requestAgg[0] || {};
  const statusCounts = mapStatusCounts(facets.statusCounts);
  const collectedStatuses = ["COLLECTED", "AWAITING_PAYMENT", "PAID", "COMPLETED"];
  return {
    summary: {
      totalAssignedRequests: facets.totals?.[0]?.count || 0,
      newAssignedRequests: statusCounts.APPROVED || 0,
      scheduledPickups: statusCounts.SCHEDULED || 0,
      collectedRequests: collectedStatuses.reduce((sum, s) => sum + (statusCounts[s] || 0), 0),
      completedRequests: statusCounts.COMPLETED || 0,
      totalCollectedWeight: roundWeight(facets.waste?.[0]?.totalWaste || 0),
    },
    collectionStats: Object.entries(statusCounts).map(([status, count]) => ({ status, count })),
    categoryDistribution: (facets.wasteByCategory || []).map((item) => ({
      categoryId: item._id,
      name: item.name,
      weight: roundWeight(item.weight || 0),
    })),
    recentRequests: recentRequests.map((r) => ({
      id: String(r._id),
      requestNumber: r.requestNumber,
      customerName: r.customer?.name || "",
      areaName: r.pickup?.areaName || "",
      status: r.status,
      paymentStatus: r.paymentStatus,
      createdAt: r.createdAt,
    })),
  };
}

export async function getPublicImpact() {
  const [activeCategories, activeAreas, completedAgg, paidAgg] = await Promise.all([
    import("../models/index.js").then((m) => m.Category.countDocuments({ active: true })),
    import("../models/index.js").then((m) => m.Area.countDocuments({ active: true })),
    CollectionRequest.aggregate([
      { $match: { status: "COMPLETED" } },
      {
        $group: {
          _id: null,
          completed: { $sum: 1 },
          wasteCollected: { $sum: requestWasteExpr },
          recycled: {
            $sum: {
              $sum: {
                $map: {
                  input: { $ifNull: ["$recycling", []] },
                  as: "r",
                  in: { $ifNull: ["$$r.recyclableWeight", 0] },
                },
              },
            },
          },
        },
      },
    ]),
    Payment.aggregate([{ $match: { status: "PAID" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
  ]);
  const impact = completedAgg[0] || { completed: 0, wasteCollected: 0, recycled: 0 };
  return {
    activeCategories,
    activeAreas,
    completedCollections: impact.completed || 0,
    wasteCollectedKg: roundWeight(impact.wasteCollected || 0),
    wasteRecycledKg: roundWeight(impact.recycled || 0),
    totalRevenue: roundMoney(paidAgg[0]?.total || 0),
  };
}
