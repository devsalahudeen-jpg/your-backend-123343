/**
 * Webhook Routes
 * POST /api/webhook - Handle Stripe webhooks
 */

const express = require('express');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { handleWebhookEvent } = require('../services/stripe');
const { db } = require('../config/firebase');

/**
 * POST /api/webhook
 * Handle Stripe webhook events
 */
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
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
});

module.exports = router;