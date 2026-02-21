/**
 * Coach Pricing Backend - Complete Setup
 * Production-ready server with Stripe integration
 * Port: 3001 (or process.env.BACKEND_PORT)
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const {
  createCheckoutSession,
  getSessionStatus,
  handleWebhookEvent,
} = require('./services/stripe');
const { db } = require('./config/firebase');

// Create Express app
const app = express();
const PORT = process.env.BACKEND_PORT || 3001;

// ============================================
// MIDDLEWARE
// ============================================

// Enable CORS
app.use(
  cors({
    origin: [
      process.env.FRONTEND_URL || 'http://localhost:8081',
      'http://localhost:3000',
      'http://127.0.0.1:8081',
      'http://127.0.0.1:3000',
    ],
    credentials: true,
  })
);

// Parse JSON (except for webhook which uses raw body)
app.use(express.json({ strict: false }));

// Request logging middleware
app.use((req, res, next) => {
  console.log(
    `\n${new Date().toISOString()} ${req.method.toUpperCase()} ${req.path}`
  );
  next();
});

// ============================================
// VALIDATION MIDDLEWARE
// ============================================

/**
 * Validate checkout request
 */
const validateCheckoutRequest = (req, res, next) => {
  const { userId, email, planId, planName, amount, billingCycle } = req.body;

  // Check all required fields
  if (!userId || !email || !planId || !planName || !amount || !billingCycle) {
    return res.status(400).json({
      error:
        'Missing required fields: userId, email, planId, planName, amount, billingCycle',
    });
  }

  // Validate amount (must be at least $0.50)
  if (amount < 50) {
    return res.status(400).json({
      error: 'Amount must be at least $0.50 (50 cents)',
    });
  }

  // Validate planId
  if (!['tier1', 'tier2', 'tier3'].includes(planId)) {
    return res.status(400).json({
      error: 'Invalid planId. Must be tier1, tier2, or tier3',
    });
  }

  // Validate billingCycle
  if (!['monthly', 'annual'].includes(billingCycle)) {
    return res.status(400).json({
      error: 'Invalid billingCycle. Must be monthly or annual',
    });
  }

  next();
};

// ============================================
// ROUTES
// ============================================

/**
 * Health check endpoint
 */
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Coach Pricing Backend is running',
    timestamp: new Date(),
    environment: process.env.NODE_ENV || 'development',
  });
});

/**
 * POST /api/checkout-session
 * Create Stripe checkout session for subscription with trial
 */
app.post('/api/checkout-session', validateCheckoutRequest, async (req, res) => {
  try {
    console.log('📝 Creating checkout session...');
    console.log('Request body:', {
      userId: req.body.userId,
      email: req.body.email,
      planId: req.body.planId,
      amount: req.body.amount,
      billingCycle: req.body.billingCycle,
    });

    // Create Stripe checkout session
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
      customerId: result.customerId,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
    };

    await db
      .collection('checkoutSessions')
      .doc(result.sessionId)
      .set(sessionData);

    console.log('✅ Checkout session created and stored');

    res.json({
      url: result.url,
      sessionId: result.sessionId,
      customerId: result.customerId,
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
 * Check payment status
 */
app.get('/api/checkout-status', async (req, res) => {
  try {
    const { sessionId } = req.query;

    if (!sessionId) {
      return res.status(400).json({
        error: 'Missing sessionId query parameter',
      });
    }

    console.log('🔍 Checking payment status for:', sessionId);

    const status = await getSessionStatus(sessionId);

    console.log('✅ Payment status retrieved:', status.paymentStatus);

    res.json(status);
  } catch (error) {
    console.error('❌ Status check error:', error);
    res.status(500).json({
      error: error.message || 'Failed to check payment status',
    });
  }
});

/**
 * POST /api/webhook
 * Handle Stripe webhook events
 */
app.post(
  '/api/webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const sig = req.headers['stripe-signature'];

    try {
      // Verify webhook signature
      const event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET
      );

      console.log(`\n📨 Webhook received: ${event.type}`);
      console.log(`Event ID: ${event.id}`);

      // Handle event
      await handleWebhookEvent(event, db);

      // Return success
      res.json({ received: true });
    } catch (error) {
      console.error('❌ Webhook error:', error.message);

      // Return 400 for signature errors
      if (error.type === 'StripeSignatureVerificationError') {
        return res.status(400).json({
          error: `Webhook Error: ${error.message}`,
        });
      }

      // Still return 200 for other errors to prevent retries
      res.status(200).json({
        error: error.message,
      });
    }
  }
);

/**
 * POST /api/cancel-subscription
 * Cancel a subscription
 */
app.post('/api/cancel-subscription', async (req, res) => {
  try {
    const { subscriptionId } = req.body;

    if (!subscriptionId) {
      return res.status(400).json({
        error: 'Missing subscriptionId',
      });
    }

    console.log('🔄 Cancelling subscription:', subscriptionId);

    // Cancel at period end (graceful cancellation)
    const subscription = await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
    });

    console.log('✅ Subscription marked for cancellation at period end');

    res.json({
      success: true,
      subscriptionId: subscription.id,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      currentPeriodEnd: new Date(subscription.current_period_end * 1000),
    });
  } catch (error) {
    console.error('❌ Cancellation error:', error);
    res.status(500).json({
      error: error.message || 'Failed to cancel subscription',
    });
  }
});

/**
 * POST /api/reactivate-subscription
 * Reactivate a cancelled subscription
 */
app.post('/api/reactivate-subscription', async (req, res) => {
  try {
    const { subscriptionId } = req.body;

    if (!subscriptionId) {
      return res.status(400).json({
        error: 'Missing subscriptionId',
      });
    }

    console.log('🔄 Reactivating subscription:', subscriptionId);

    // Reactivate by removing cancel_at_period_end
    const subscription = await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: false,
    });

    console.log('✅ Subscription reactivated');

    res.json({
      success: true,
      subscriptionId: subscription.id,
      status: subscription.status,
    });
  } catch (error) {
    console.error('❌ Reactivation error:', error);
    res.status(500).json({
      error: error.message || 'Failed to reactivate subscription',
    });
  }
});

/**
 * GET /api/subscription-details?subscriptionId=xxx
 * Get subscription details from Stripe
 */
app.get('/api/subscription-details', async (req, res) => {
  try {
    const { subscriptionId } = req.query;

    if (!subscriptionId) {
      return res.status(400).json({
        error: 'Missing subscriptionId query parameter',
      });
    }

    console.log('🔍 Fetching subscription details:', subscriptionId);

    const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['items.data.price.product'],
    });

    res.json({
      id: subscription.id,
      status: subscription.status,
      customer: subscription.customer,
      currentPeriodStart: new Date(subscription.current_period_start * 1000),
      currentPeriodEnd: new Date(subscription.current_period_end * 1000),
      trialEnd: subscription.trial_end
        ? new Date(subscription.trial_end * 1000)
        : null,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      items: subscription.items.data.map((item) => ({
        id: item.id,
        price: item.price.unit_amount / 100,
        currency: item.price.currency,
        interval: item.price.recurring?.interval,
      })),
    });
  } catch (error) {
    console.error('❌ Error fetching subscription details:', error);
    res.status(500).json({
      error: error.message || 'Failed to fetch subscription details',
    });
  }
});


// ============================================
// 404 HANDLER
// ============================================

app.use((req, res) => {
  res.status(404).json({
    error: 'Route not found',
    path: req.path,
    method: req.method,
  });
});

// ============================================
// ERROR HANDLER
// ============================================

app.use((error, req, res, next) => {
  console.error('❌ Unhandled Error:', error);
  res.status(500).json({
    error: error.message || 'Internal server error',
  });
});

// ============================================
// START SERVER
// ============================================

const server = app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════════════════╗
║     🚀 Coach Pricing Backend Running                   ║
╠════════════════════════════════════════════════════════╣
║                                                        ║
║  Server: http://localhost:${PORT}                      ║
║  Health: http://localhost:${PORT}/health              ║
║                                                        ║
║  ENDPOINTS:                                            ║
║  • POST http://localhost:${PORT}/api/checkout-session ║
║  • GET  http://localhost:${PORT}/api/checkout-status  ║
║  • POST http://localhost:${PORT}/api/webhook          ║
║  • POST http://localhost:${PORT}/api/cancel-subscription
║  • POST http://localhost:${PORT}/api/reactivate-subscription
║  • GET  http://localhost:${PORT}/api/subscription-details
║                                                        ║
║  Environment: ${process.env.NODE_ENV || 'development'}  ║
║  Frontend: ${process.env.FRONTEND_URL || 'http://localhost:8081'}
║  Stripe Key: ${process.env.STRIPE_SECRET_KEY ? '✅ Configured' : '❌ Missing'}
║                                                        ║
╚════════════════════════════════════════════════════════╝
  `);
});

// Handle shutdown gracefully
process.on('SIGTERM', () => {
  console.log('\n🛑 SIGTERM received, shutting down gracefully...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('\n🛑 SIGINT received, shutting down gracefully...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

module.exports = app;