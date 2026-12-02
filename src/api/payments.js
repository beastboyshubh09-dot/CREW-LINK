import { getSupabaseClient } from '../lib/supabase';

function loadRazorpay() {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Razorpay Checkout SDK failed to load. Check your network connection.'));
    document.body.appendChild(script);
  });
}

export const paymentsApi = {
  async pay(job) {
    const rzpKey = import.meta.env.VITE_RAZORPAY_KEY_ID;
    if (!rzpKey || rzpKey.includes('your_key')) {
      throw new Error('Set VITE_RAZORPAY_KEY_ID in the deployment environment before accepting payments.');
    }
    const client = getSupabaseClient();
    const { data: order, error: orderError } = await client.functions.invoke('create-razorpay-order', {
      body: { job_id: job.id }
    });
    if (orderError || !order) throw new Error(orderError?.message || 'Failed to initialize payment order with server.');

    await loadRazorpay();

    return new Promise((resolve, reject) => {
      const checkout = new window.Razorpay({
        key: rzpKey,
        amount: order.amount,
        currency: order.currency || 'INR',
        name: 'CrewLink Coordinated Workforce',
        description: `Payment for Job ${job.job_code || job.id}`,
        order_id: order.id,
        handler: async (response) => {
          try {
            const { data, error } = await client.functions.invoke('verify-razorpay-payment', {
              body: { ...response, job_id: job.id }
            });
            if (error) throw new Error(error.message || 'Signature verification failed.');
            resolve(data);
          } catch (error) {
            reject(error);
          }
        },
        modal: { ondismiss: () => reject(new Error('Payment was cancelled by user.')) },
        theme: { color: '#176b5b' }
      });
      checkout.open();
    });
  }
};
