/**
 * Middleware for request validation
 */

// Validate checkout request
const validateCheckoutRequest = (req, res, next) => {
  const { userId, email, planId, planName, amount, billingCycle } = req.body;

  // Check all required fields
  if (!userId || !email || !planId || !planName || !amount || !billingCycle) {
    return res.status(400).json({
      error: 'Missing required fields: userId, email, planId, planName, amount, billingCycle'
    });
  }

  // Validate amount (must be at least $0.50)
  if (amount < 50) {
    return res.status(400).json({
      error: 'Amount must be at least $0.50 (50 cents)'
    });
  }

  // Validate planId
  if (!['tier1', 'tier2', 'tier3'].includes(planId)) {
    return res.status(400).json({
      error: 'Invalid planId. Must be tier1, tier2, or tier3'
    });
  }

  // Validate billingCycle
  if (!['monthly', 'annual'].includes(billingCycle)) {
    return res.status(400).json({
      error: 'Invalid billingCycle. Must be monthly or annual'
    });
  }

  // All good, continue
  next();
};

module.exports = { validateCheckoutRequest };