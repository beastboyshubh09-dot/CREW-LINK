import { getSupabaseClient } from '../lib/supabase';

function throwOnErrors(results) {
  const failed = results.find(({ error }) => error);
  if (failed) throw failed.error;
}

export const adminApi = {
  async overview() {
    const client = getSupabaseClient();
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const weekStart = new Date();
    weekStart.setHours(0, 0, 0, 0);
    weekStart.setDate(weekStart.getDate() - 6);

    const [users, verifiedWorkers, jobs, pendingVerifications, revenue, weeklyJobs] = await Promise.all([
      client.from('profiles').select('id', { count: 'exact', head: true }),
      client.from('worker_profiles').select('user_id', { count: 'exact', head: true }).eq('verification_status', 'approved'),
      client.from('jobs').select('id', { count: 'exact', head: true }).in('status', ['pending_crew', 'partially_allocated', 'crew_ready', 'in_progress']),
      client.from('worker_profiles').select('user_id', { count: 'exact', head: true }).eq('verification_status', 'pending'),
      client.from('payments').select('amount').eq('status', 'captured').gte('created_at', monthStart.toISOString()),
      client.from('jobs').select('created_at').gte('created_at', weekStart.toISOString())
    ]);
    throwOnErrors([users, verifiedWorkers, jobs, pendingVerifications, revenue, weeklyJobs]);

    const dates = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(weekStart);
      date.setDate(weekStart.getDate() + index);
      return date.toISOString().slice(0, 10);
    });
    const weekly = dates.map((day) => weeklyJobs.data.filter((job) => job.created_at.slice(0, 10) === day).length);
    const weekdays = dates.map((day) => new Date(`${day}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 1));

    return {
      users: users.count ?? 0,
      verifiedWorkers: verifiedWorkers.count ?? 0,
      activeJobs: jobs.count ?? 0,
      revenue: revenue.data.reduce((total, payment) => total + Number(payment.amount), 0),
      pendingVerifications: pendingVerifications.count ?? 0,
      weekly,
      weekdays
    };
  },

  async verifications() {
    const { data, error } = await getSupabaseClient()
      .from('worker_profiles')
      .select('*, profile:profiles (full_name, email, phone)')
      .eq('verification_status', 'pending');
    if (error) throw error;

    return data.map((worker) => ({
      id: worker.user_id,
      name: worker.profile?.full_name || 'Worker Applicant',
      email: worker.profile?.email,
      phone: worker.profile?.phone,
      skills: worker.skills,
      status: worker.verification_status,
      idProof: worker.id_proof_url,
      idProofType: worker.id_proof_type,
      is_crew_leader: worker.is_crew_leader,
      appliedAt: worker.created_at
    }));
  },

  async decideVerification(id, decision) {
    const client = getSupabaseClient();
    const status = decision === 'approve' ? 'approved' : 'rejected';
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!authData.user) throw new Error('Sign in before updating a verification.');

    const { data, error } = await client
      .from('worker_profiles')
      .update({
        verification_status: status,
        verified_at: new Date().toISOString(),
        verified_by: authData.user.id
      })
      .eq('user_id', id)
      .select('user_id')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Worker profile was not found or you do not have permission to update it.');

    const { error: notificationError } = await client.from('notifications').insert({
      user_id: id,
      title: status === 'approved' ? 'Profile Verified!' : 'Verification Update',
      message: status === 'approved'
        ? 'Your worker profile has been approved. You can now go online to receive crew invitations.'
        : 'Your verification submission was not approved. Please contact support.',
      type: 'verification'
    });
    if (notificationError) throw notificationError;
    return { id, status };
  },

  async users(search = '') {
    let query = getSupabaseClient().from('profiles').select('*').order('created_at', { ascending: false });
    if (search) query = query.or(`full_name.ilike.%${search}%,email.ilike.%${search}%`);

    const { data, error } = await query;
    if (error) throw error;
    return data.map((user) => ({
      id: user.id,
      name: user.full_name,
      email: user.email,
      role: user.role === 'customer' ? 'requester' : user.role,
      phone: user.phone,
      status: 'active',
      joined: user.created_at?.slice(0, 10)
    }));
  },

  async jobs() {
    const { data, error } = await getSupabaseClient()
      .from('jobs')
      .select('*, customer:profiles!jobs_customer_id_fkey(full_name)')
      .order('created_at', { ascending: false });
    if (error) throw error;

    return data.map((job) => ({
      id: job.id,
      jobCode: job.job_code,
      type: job.category_name,
      title: job.title,
      customerName: job.customer?.full_name || 'Unknown requester',
      workers: job.workers_needed,
      duration: job.duration_hours,
      date: `${job.scheduled_date}T${job.scheduled_time}`,
      location: {
        lat: Number(job.location_lat),
        lng: Number(job.location_lng),
        address: job.location_address
      },
      status: job.status,
      price: Number(job.estimated_total),
      crewAllocatedCount: job.crew_allocated_count,
      createdAt: job.created_at
    }));
  }
};
