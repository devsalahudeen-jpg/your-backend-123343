/**
 * Checkout Routes
 * POST /api/checkout-session - Create checkout
 * GET /api/checkout-status - Check payment status
 */

const express = require('express');
const router = express.Router();
const { createCheckoutSession, getSessionStatus } = require('../services/stripe');
const { validateCheckoutRequest } = require('../middleware/auth');
const { db } = require('../config/firebase');

/**
 * POST /api/checkout-session
 * Create Stripe checkout session
 */
router.post('/checkout-session', validateCheckoutRequest, async (req, res) => {
  try {
    console.log('📝 Creating checkout session...');
    console.log('Request body:', req.body);

    const result = await createCheckoutSession(req.body);

    // Save session to Firestore for tracking
    const sessionData = {
      sessionId: result.sessionId,
      userId: req.body.userId,
      email: req.body.email,
      planId: req.body.planId,
      planName: req.body.planName,
      amount: req.body.amount,
      billingCycle: req.body.billingCycle,
      status: 'open',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
    };

    await db.collection('checkoutSessions').doc(result.sessionId).set(sessionData);

    console.log('✅ Checkout session created:', result.sessionId);

    res.json({
      url: result.url,
      sessionId: result.sessionId,
    });
  } catch (error) {
    console.error('❌ Checkout error:', error);
    res.status(500).json({
      error: error.message || 'Failed to create checkout session',
    });
  }
});

/**
 * GET /api/checkout-status?sessionId=xxx
 * Get payment status
 */
router.get('/checkout-status', async (req, res) => {
  try {
    const { sessionId } = req.query;

    if (!sessionId) {
      return res.status(400).json({
        error: 'Missing sessionId query parameter',
      });
    }

    console.log('🔍 Checking payment status for:', sessionId);

    const status = await getSessionStatus(sessionId);

    console.log('✅ Payment status:', status.status);

    res.json(status);
  } catch (error) {
    console.error('❌ Status check error:', error);
    res.status(500).json({
      error: error.message || 'Failed to check payment status',
    });
  }
});

module.exports = router;