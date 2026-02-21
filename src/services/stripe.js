/**
 * Stripe Service - Complete Stripe Integration
 * Handles checkout sessions, payments, subscriptions, and webhooks
 */

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

/**
 * Create checkout session for subscription with trial
 */
const createCheckoutSession = async (sessionData) => {
  const {
    userId,
    email,
    planId,
    planName,
    amount, // Amount in cents
    billingCycle,
    metadata = {},
  } = sessionData;

  try {
    console.log('🔄 Creating checkout session...');
    console.log('User:', userId);
    console.log('Plan:', planId);
    console.log('Amount:', amount, 'cents');

    // Step 1: Create or get Stripe customer
    const customers = await stripe.customers.list({
      email: email,
      limit: 1,
    });

    let customerId;
    if (customers.data.length > 0) {
      customerId = customers.data[0].id;
      console.log('✅ Found existing customer:', customerId);
    } else {
      const customer = await stripe.customers.create({
        email,
        metadata: { userId, userType: 'coach' },
      });
      customerId = customer.id;
      console.log('✅ Created new customer:', customerId);
    }

    // Step 2: Determine billing interval
    const billingInterval = billingCycle === 'annual' ? 'year' : 'month';

    // Step 3: Create checkout session with 14-day trial
    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: planName,
              description: `${planName} - ${billingCycle} billing`,
              metadata: {
                planId,
                billingCycle,
              },
            },
            unit_amount: amount,
            recurring: {
              interval: billingInterval,
              interval_count: 1,
            },
          },
          quantity: 1,
        },
      ],
      subscription_data: {
        metadata: {
          userId,
          planId,
          billingCycle,
          userType: 'coach',
          ...metadata,
        },
        trial_period_days: 14, // 14-day free trial
        trial_settings: {
          end_behavior: {
            missing_payment_method: 'cancel',
          },
        },
      },
      success_url: `${process.env.FRONTEND_URL}/(coach)/CoachDashboard?session_id={CHECKOUT_SESSION_ID}&status=success`,
      cancel_url: `${process.env.FRONTEND_URL}/(coach)/PricingScreen?session_id={CHECKOUT_SESSION_ID}&status=cancelled`,
      billing_address_collection: 'required',
    });

    console.log(`✅ Checkout session created: ${session.id}`);
    console.log(`   Trial period: 14 days`);
    console.log(`   Amount: $${(amount / 100).toFixed(2)} ${billingInterval}`);

    return {
      url: session.url,
      sessionId: session.id,
      customerId,
    };
  } catch (error) {
    console.error('❌ Error creating checkout session:', error.message);
    throw error;
  }
};

/**
 * Get session status and payment details
 */
const getSessionStatus = async (sessionId) => {
  try {
    console.log('🔍 Retrieving session status...');

    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['line_items', 'subscription'],
    });

    console.log('Session status:', session.payment_status);

    return {
      status: session.payment_status === 'paid' ? 'complete' : session.payment_status,
      paymentStatus: session.payment_status,
      customerId: session.customer,
      subscriptionId: session.subscription,
      sessionId: session.id,
      email: session.customer_email,
      billingDetails: session.customer_details,
      lineItems: session.line_items?.data || [],
      amountTotal: session.amount_total,
      amountSubtotal: session.amount_subtotal,
    };
  } catch (error) {
    console.error('❌ Error getting session status:', error.message);
    throw error;
  }
};

/**
 * Get subscription details from Stripe
 */
const getSubscriptionDetails = async (subscriptionId) => {
  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['items.data.price.product'],
    });

    return {
      id: subscription.id,
      customerId: subscription.customer,
      status: subscription.status,
      currentPeriodStart: new Date(subscription.current_period_start * 1000),
      currentPeriodEnd: new Date(subscription.current_period_end * 1000),
      trialStart: subscription.trial_start
        ? new Date(subscription.trial_start * 1000)
        : null,
      trialEnd: subscription.trial_end
        ? new Date(subscription.trial_end * 1000)
        : null,
      items: subscription.items.data.map((item) => ({
        id: item.id,
        priceId: item.price.id,
        productId: item.price.product.id,
        amount: item.price.unit_amount,
        currency: item.price.currency,
        interval: item.price.recurring?.interval,
      })),
      metadata: subscription.metadata,
    };
  } catch (error) {
    console.error('❌ Error getting subscription details:', error.message);
    throw error;
  }
};

/**
 * Handle webhook events from Stripe
 */
const handleWebhookEvent = async (event, db) => {
  console.log(`\n📨 Webhook received: ${event.type}`);
  console.log(`Event ID: ${event.id}`);

  switch (event.type) {
    case 'checkout.session.completed':
      await handleCheckoutSessionCompleted(event.data.object, db);
      break;

    case 'customer.subscription.created':
      await handleSubscriptionCreated(event.data.object, db);
      break;

    case 'customer.subscription.updated':
      await handleSubscriptionUpdated(event.data.object, db);
      break;

    case 'customer.subscription.deleted':
      await handleSubscriptionDeleted(event.data.object, db);
      break;

    case 'customer.subscription.trial_will_end':
      await handleTrialWillEnd(event.data.object, db);
      break;

    case 'invoice.created':
      await handleInvoiceCreated(event.data.object, db);
      break;

    case 'invoice.payment_succeeded':
      await handlePaymentSucceeded(event.data.object, db);
      break;

    case 'invoice.payment_failed':
      await handlePaymentFailed(event.data.object, db);
      break;

    default:
      console.log(`⚠️ Unhandled event type: ${event.type}`);
  }

  return true;
};

/**
 * Handle checkout.session.completed
 */
const handleCheckoutSessionCompleted = async (session, db) => {
  try {
    const userId = session.metadata?.userId;
    const planId = session.metadata?.planId;
    const billingCycle = session.metadata?.billingCycle;

    if (!userId) {
      console.error('❌ No userId in session metadata');
      return;
    }

    console.log(`✅ Checkout completed for user: ${userId}`);

    // Update coach subscription in Firestore
    await db.collection('coaches').doc(userId).update({
      subscriptionStatus: 'active',
      subscriptionPlan: planId,
      billingCycle: billingCycle,
      stripeCustomerId: session.customer,
      stripeSubscriptionId: session.subscription,
      stripeSessionId: session.id,
      subscriptionStartDate: new Date(),
      lastPaymentDate: new Date(),
      isSubscriptionActive: true,
      isTrialActive: true,
      trialDaysRemaining: 14,
      autoRenew: true,
      updatedAt: new Date(),
    });

    // Log transaction
    await db.collection('subscriptionHistory').add({
      userId,
      coachId: userId,
      event: 'subscription_activated',
      planId,
      billingCycle,
      amount: session.amount_total / 100,
      stripeSessionId: session.id,
      stripeCustomerId: session.customer,
      stripeSubscriptionId: session.subscription,
      timestamp: new Date(),
    });

    console.log(`✅ Subscription activated in Firestore for: ${userId}`);
  } catch (error) {
    console.error('❌ Error handling checkout completion:', error);
  }
};

/**
 * Handle customer.subscription.created
 */
const handleSubscriptionCreated = async (subscription, db) => {
  try {
    const userId = subscription.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in subscription metadata');
      return;
    }

    console.log(`✅ Subscription created: ${subscription.id}`);

    await db.collection('coaches').doc(userId).update({
      stripeSubscriptionId: subscription.id,
      subscriptionStatus: subscription.status === 'active' ? 'active' : 'pending',
      trialEndsAt: subscription.trial_end
        ? new Date(subscription.trial_end * 1000)
        : null,
      nextBillingDate: subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000)
        : null,
      updatedAt: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling subscription creation:', error);
  }
};

/**
 * Handle customer.subscription.updated
 */
const handleSubscriptionUpdated = async (subscription, db) => {
  try {
    const userId = subscription.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in subscription metadata');
      return;
    }

    console.log(`✅ Subscription updated: ${subscription.id}`);

    await db.collection('coaches').doc(userId).update({
      subscriptionStatus: subscription.status,
      nextBillingDate: subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000)
        : null,
      trialEndsAt: subscription.trial_end
        ? new Date(subscription.trial_end * 1000)
        : null,
      updatedAt: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling subscription update:', error);
  }
};

/**
 * Handle customer.subscription.deleted (cancelled)
 */
const handleSubscriptionDeleted = async (subscription, db) => {
  try {
    const userId = subscription.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in subscription metadata');
      return;
    }

    console.log(`✅ Subscription cancelled: ${subscription.id}`);

    await db.collection('coaches').doc(userId).update({
      subscriptionStatus: 'cancelled',
      subscriptionPlan: null,
      isSubscriptionActive: false,
      isTrialActive: false,
      cancelledAt: new Date(),
      autoRenew: false,
      updatedAt: new Date(),
    });

    // Log cancellation
    await db.collection('subscriptionHistory').add({
      userId,
      coachId: userId,
      event: 'subscription_cancelled',
      stripeSubscriptionId: subscription.id,
      timestamp: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling subscription cancellation:', error);
  }
};

/**
 * Handle customer.subscription.trial_will_end (7 days before trial end)
 */
const handleTrialWillEnd = async (subscription, db) => {
  try {
    const userId = subscription.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in subscription metadata');
      return;
    }

    console.log(`⚠️ Trial ending soon for user: ${userId}`);

    // Send notification to user
    await db.collection('notifications').add({
      userId,
      type: 'trial_ending',
      subject: 'Your free trial ends in 7 days',
      message: 'Your 14-day free trial ends in 7 days. Your card will be charged automatically.',
      read: false,
      createdAt: new Date(),
    });

    // Log event
    await db.collection('subscriptionHistory').add({
      userId,
      coachId: userId,
      event: 'trial_will_end_notification_sent',
      timestamp: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling trial ending notification:', error);
  }
};

/**
 * Handle invoice.created
 */
const handleInvoiceCreated = async (invoice, db) => {
  try {
    const userId = invoice.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in invoice metadata');
      return;
    }

    console.log(`📄 Invoice created for user: ${userId}`);

    // Log event
    await db.collection('subscriptionHistory').add({
      userId,
      coachId: userId,
      event: 'invoice_created',
      invoiceId: invoice.id,
      amount: invoice.amount_due / 100,
      dueDate: new Date(invoice.due_date * 1000),
      timestamp: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling invoice creation:', error);
  }
};

/**
 * Handle invoice.payment_succeeded
 */
const handlePaymentSucceeded = async (invoice, db) => {
  try {
    const userId = invoice.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in invoice metadata');
      return;
    }

    console.log(`✅ Payment succeeded for user: ${userId}`);

    // Update coach subscription
    await db.collection('coaches').doc(userId).update({
      lastPaymentDate: new Date(),
      lastPaymentFailed: false,
      failureAt: null,
      updatedAt: new Date(),
    });

    // Log event
    await db.collection('subscriptionHistory').add({
      userId,
      coachId: userId,
      event: 'payment_succeeded',
      invoiceId: invoice.id,
      amount: invoice.amount_paid / 100,
      timestamp: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling successful payment:', error);
  }
};

/**
 * Handle invoice.payment_failed
 */
const handlePaymentFailed = async (invoice, db) => {
  try {
    const userId = invoice.metadata?.userId;

    if (!userId) {
      console.error('❌ No userId in invoice metadata');
      return;
    }

    console.log(`❌ Payment failed for user: ${userId}`);

    // Update coach subscription
    await db.collection('coaches').doc(userId).update({
      lastPaymentFailed: true,
      lastFailureReason:
        invoice.last_finalization_error?.message || 'Payment failed',
      failureAt: new Date(),
      updatedAt: new Date(),
    });

    // Send notification to user
    await db.collection('notifications').add({
      userId,
      type: 'payment_failed',
      subject: 'Payment Failed',
      message:
        'Your subscription payment failed. Please update your payment method.',
      read: false,
      createdAt: new Date(),
    });

    // Log failure
    await db.collection('subscriptionHistory').add({
      userId,
      coachId: userId,
      event: 'payment_failed',
      invoiceId: invoice.id,
      error: invoice.last_finalization_error?.message,
      timestamp: new Date(),
    });
  } catch (error) {
    console.error('❌ Error handling payment failure:', error);
  }
};

/**
 * Cancel subscription in Stripe
 */
const cancelStripeSubscription = async (subscriptionId, immediately = false) => {
  try {
    const params = immediately ? { prorate: true } : {};
    const subscription = await stripe.subscriptions.del(subscriptionId, params);

    console.log(
      `✅ Subscription cancelled: ${subscriptionId}`,
      immediately ? '(immediately)' : '(at period end)'
    );

    return subscription;
  } catch (error) {
    console.error('❌ Error cancelling Stripe subscription:', error.message);
    throw error;
  }
};

/**
 * Update subscription plan
 */
const updateSubscriptionPlan = async (subscriptionId, priceId) => {
  try {
    // Get subscription items
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    const itemId = subscription.items.data[0].id;

    // Update item with new price
    const updated = await stripe.subscriptionItems.update(itemId, {
      price: priceId,
    });

    console.log(`✅ Subscription plan updated: ${subscriptionId}`);

    return updated;
  } catch (error) {
    console.error('❌ Error updating subscription plan:', error.message);
    throw error;
  }
};

module.exports = {
  createCheckoutSession,
  getSessionStatus,
  getSubscriptionDetails,
  handleWebhookEvent,
  cancelStripeSubscription,
  updateSubscriptionPlan,
};