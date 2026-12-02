import { getSupabaseClient } from '../lib/supabase.js';
import { extractCoordinates } from '../utils/location.js';

const jobSelect = `
  *,
  job_assignments (
    id,
    status,
    worker_pay,
    worker:worker_profiles (
      user_id,
      rating,
      profile:profiles (full_name, phone)
    )
  )
`;

function mapJob(job) {
  const status = {
    draft: 'pending',
    pending_crew: 'matching',
    partially_allocated: 'matching',
    crew_ready: 'assigned',
    confirmed: 'assigned',
    in_progress: 'in progress'
  }[job.status] || job.status;

  return {
    id: job.id,
    jobCode: job.job_code,
    type: job.category_name,
    title: job.title,
    description: job.description,
    workers: job.workers_needed,
    duration: job.duration_hours,
    date: `${job.scheduled_date}T${job.scheduled_time}`,
    location: {
      lat: Number(job.location_lat),
      lng: Number(job.location_lng),
      address: job.location_address
    },
    status,
    price: Number(job.estimated_total),
    crewAllocatedCount: job.crew_allocated_count,
    createdAt: job.created_at,
    crew: (job.job_assignments || []).map((assignment) => ({
      id: assignment.worker?.user_id,
      name: assignment.worker?.profile?.full_name || 'Assigned Worker',
      phone: assignment.worker?.profile?.phone,
      rating: Number(assignment.worker?.rating || 5),
      status: assignment.status
    }))
  };
}

export const jobsApi = {
  async list({ status, search } = {}) {
    const client = getSupabaseClient();
    let query = client.from('jobs').select(jobSelect).order('created_at', { ascending: false });

    if (status === 'pending') query = query.eq('status', 'draft');
    if (status === 'matching') query = query.in('status', ['pending_crew', 'partially_allocated']);
    if (status === 'assigned') query = query.in('status', ['crew_ready', 'confirmed']);
    if (status === 'in progress') query = query.eq('status', 'in_progress');
    if (status && ['completed', 'cancelled', 'disputed'].includes(status)) query = query.eq('status', status);
    if (search) {
      query = query.or(`title.ilike.%${search}%,location_address.ilike.%${search}%,job_code.ilike.%${search}%`);
    }

    const { data, error } = await query;
    if (error) throw error;
    return data.map(mapJob);
  },

  async get(id) {
    const { data, error } = await getSupabaseClient()
      .from('jobs')
      .select(jobSelect)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapJob(data) : null;
  },

  async create(payload) {
    const client = getSupabaseClient();
    const coords = extractCoordinates(payload.location);
    if (!coords) throw new Error('Choose a valid job location before posting.');
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!authData.user) throw new Error('Sign in before posting a job.');

    const address = payload.location.address || payload.address;
    if (!address) throw new Error('Choose a job address before posting.');

    const totalEstimate = payload.workers * payload.duration * 300;
    const { data: job, error } = await client
      .from('jobs')
      .insert({
        customer_id: authData.user.id,
        category_name: payload.type || 'Home shifting',
        title: `${payload.type || 'Labor Request'} (${payload.workers} workers)`,
        description: payload.description || '',
        workers_needed: payload.workers,
        duration_hours: payload.duration,
        scheduled_date: payload.date.split('T')[0],
        scheduled_time: payload.date.split('T')[1]?.slice(0, 5) || '10:00',
        location_lat: coords.lat,
        location_lng: coords.lng,
        location_address: address,
        location_geom: `POINT(${coords.lng} ${coords.lat})`,
        search_radius_km: payload.search_radius_km || 15,
        estimated_total: totalEstimate,
        status: 'pending_crew'
      })
      .select()
      .single();
    if (error) throw error;

    if (payload.worker_ids?.length) {
      const { error: allocationError } = await client.rpc('confirm_crew_allocation', {
        p_job_id: job.id,
        p_worker_ids: payload.worker_ids
      });
      if (allocationError) throw allocationError;
    }

    return {
      ...mapJob(job),
      type: job.category_name,
      location: { lat: coords.lat, lng: coords.lng, address },
      price: totalEstimate,
      workers: job.workers_needed,
      duration: job.duration_hours,
      crew: []
    };
  },

  async cancel(id, reason = 'Cancelled by user') {
    const { data, error } = await getSupabaseClient()
      .from('jobs')
      .update({ status: 'cancelled', cancellation_reason: reason, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Job was not found or you do not have permission to cancel it.');
    return data;
  },

  async review(id, { workers, comment = '' }) {
    const client = getSupabaseClient();
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!authData.user) throw new Error('Sign in before submitting a review.');

    const reviews = Object.entries(workers || {}).map(([workerId, rating]) => ({
      job_id: id,
      reviewer_id: authData.user.id,
      reviewee_id: workerId,
      role: 'customer',
      rating,
      comment
    }));
    if (!reviews.length) throw new Error('Select a rating for each worker before submitting.');

    const { error } = await client.from('reviews').insert(reviews);
    if (error) throw error;
    return { success: true };
  }
};
