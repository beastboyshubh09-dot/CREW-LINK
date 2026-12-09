import { getSupabaseClient } from '../lib/supabase.js';
import { formatApiError, logDevError } from '../utils/errors.js';
import { extractCoordinates } from '../utils/location.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const jobSelect = `
  *,
  job_assignments (
    id,
    status,
    worker_pay,
    worker:worker_profiles (
      user_id,
      rating,
      profile:profiles!worker_profiles_user_id_fkey (full_name, phone)
    )
  )
`;

function parseScheduledDateTime(value) {
  if (!value || typeof value !== 'string') {
    throw new Error('Choose a valid scheduled date and time.');
  }
  const trimmed = value.trim();
  const localMatch = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (localMatch) {
    return {
      scheduledDate: localMatch[1],
      scheduledTime: `${localMatch[2]}:${localMatch[3] || '00'}`
    };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Choose a valid scheduled date and time.');
  }
  const pad = (n) => String(n).padStart(2, '0');
  return {
    scheduledDate: `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`,
    scheduledTime: `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:00`
  };
}

function sanitizePostgrestSearch(search) {
  return String(search || '')
    .trim()
    .replace(/[(),*\\"%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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
    crew: (job.job_assignments || []).map((assignment) => {
      const workerProfile = Array.isArray(assignment.worker) ? assignment.worker[0] : assignment.worker;
      const profile = Array.isArray(workerProfile?.profile) ? workerProfile.profile[0] : workerProfile?.profile;
      return {
        id: workerProfile?.user_id,
        name: profile?.full_name || 'Assigned Worker',
        phone: profile?.phone,
        rating: Number(workerProfile?.rating || 5),
        status: assignment.status
      };
    })
  };
}

async function fetchJob(client, id) {
  const { data, error } = await client
    .from('jobs')
    .select(jobSelect)
    .eq('id', id)
    .maybeSingle();
  if (error) {
    logDevError('jobs.get', error);
    throw new Error(formatApiError(error, 'Could not load job details.'));
  }
  return data ? mapJob(data) : null;
}

export function createJobsApi(getClient = getSupabaseClient) {
  return {
  async list({ status, search } = {}) {
    const client = getClient();
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) {
      logDevError('jobs.list.auth', authError);
      throw new Error(formatApiError(authError, 'Sign in to view your jobs.'));
    }
    if (!authData?.user) throw new Error('Sign in to view your jobs.');

    let query = client
      .from('jobs')
      .select(jobSelect)
      .eq('customer_id', authData.user.id)
      .order('created_at', { ascending: false });

    if (status === 'pending') query = query.eq('status', 'draft');
    if (status === 'matching') query = query.in('status', ['pending_crew', 'partially_allocated']);
    if (status === 'assigned') query = query.in('status', ['crew_ready', 'confirmed']);
    if (status === 'in progress') query = query.eq('status', 'in_progress');
    if (status && ['completed', 'cancelled', 'disputed'].includes(status)) query = query.eq('status', status);

    const searchTerm = sanitizePostgrestSearch(search);
    if (searchTerm) {
      query = query.or(
        `title.ilike.%${searchTerm}%,location_address.ilike.%${searchTerm}%,job_code.ilike.%${searchTerm}%,category_name.ilike.%${searchTerm}%`
      );
    }

    const { data, error } = await query;
    if (error) {
      logDevError('jobs.list', error);
      throw new Error(formatApiError(error, 'Could not load your jobs.'));
    }
    return (data || []).map(mapJob);
  },

  async get(id) {
    if (!id || !UUID_REGEX.test(String(id))) {
      return null;
    }
    return fetchJob(getClient(), id);
  },

  async match(id) {
    if (!id || !UUID_REGEX.test(String(id))) {
      throw new Error('Invalid job identifier.');
    }
    const { data, error } = await getClient().rpc('dispatch_job_invitations', { p_job_id: id });
    if (error) {
      logDevError('jobs.match', error);
      throw new Error(formatApiError(error, 'Could not match this job to nearby workers.'));
    }
    return data;
  },

  async create(payload) {
    const client = getClient();
    const coords = extractCoordinates(payload.location)
      || extractCoordinates({ lat: payload.job_latitude, lng: payload.job_longitude });
    if (!coords) throw new Error('Choose a valid job location before posting.');

    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) {
      logDevError('jobs.create.auth', authError);
      throw new Error(formatApiError(authError, 'Sign in before posting a job.'));
    }
    if (!authData.user) throw new Error('Sign in before posting a job.');

    const address = String(payload.location?.address || payload.job_address || payload.address || '').trim();
    if (!address) throw new Error('Choose a job address before posting.');

    const workersNeeded = Math.trunc(Number(payload.workers));
    const durationHours = Math.trunc(Number(payload.duration));
    if (!Number.isInteger(workersNeeded) || workersNeeded < 1 || workersNeeded > 20) {
      throw new Error('Workers needed must be between 1 and 20.');
    }
    if (!Number.isInteger(durationHours) || durationHours < 1 || durationHours > 12) {
      throw new Error('Duration must be between 1 and 12 hours.');
    }

    const { scheduledDate, scheduledTime } = parseScheduledDateTime(payload.date);
    const categoryName = String(payload.type || payload.category_name || 'Home shifting').trim();

    let categoryId = payload.category_id && UUID_REGEX.test(String(payload.category_id)) ? payload.category_id : null;
    if (!categoryId) {
      const { data: matchedCategory } = await client
        .from('categories')
        .select('id')
        .ilike('name', categoryName)
        .limit(1)
        .maybeSingle();
      if (matchedCategory?.id) categoryId = matchedCategory.id;
    }

    const ratePerWorkerHour = 300;
    const totalEstimate = workersNeeded * durationHours * ratePerWorkerHour;
    const roundedLat = Number(coords.lat.toFixed(6));
    const roundedLng = Number(coords.lng.toFixed(6));
    const locationArea = [payload.city, payload.state]
      .map((part) => String(part || '').trim())
      .filter(Boolean)
      .join(', ');

    const insertRow = {
      customer_id: authData.user.id,
      ...(categoryId ? { category_id: categoryId } : {}),
      category_name: categoryName,
      title: String(payload.title || `${categoryName} (${workersNeeded} workers)`).trim(),
      description: String(payload.description || '').trim(),
      workers_needed: workersNeeded,
      duration_hours: durationHours,
      scheduled_date: scheduledDate,
      scheduled_time: scheduledTime,
      location_area: locationArea || null,
      location_lat: roundedLat,
      location_lng: roundedLng,
      location_address: address,
      location_geom: `SRID=4326;POINT(${roundedLng} ${roundedLat})`,
      search_radius_km: Number(payload.search_radius_km) || 15,
      rate_per_worker_hour: ratePerWorkerHour,
      estimated_total: totalEstimate,
      status: 'pending_crew'
    };

    const { data: job, error } = await client
      .from('jobs')
      .insert(insertRow)
      .select(jobSelect)
      .single();
    if (error) {
      logDevError('jobs.create.insert', error);
      throw new Error(formatApiError(error, 'Could not post your job. Please retry.'));
    }

    const validWorkerIds = (payload.worker_ids || []).filter((id) => UUID_REGEX.test(String(id)));
    if (validWorkerIds.length) {
      const { error: allocationError } = await client.rpc('confirm_crew_allocation', {
        p_job_id: job.id,
        p_worker_ids: validWorkerIds
      });
      if (allocationError) {
        logDevError('jobs.create.allocate', allocationError);
        throw new Error(formatApiError(allocationError, 'Job was created, but crew allocation failed.'));
      }
    }

    const { error: matchingError } = await client.rpc('dispatch_job_invitations', { p_job_id: job.id });
    if (matchingError) {
      logDevError('jobs.create.match', matchingError);
      throw new Error(formatApiError(matchingError, 'Job was posted, but nearby worker matching could not be completed.'));
    }

    if (validWorkerIds.length) return (await fetchJob(client, job.id)) || mapJob(job);

    return mapJob(job);
  },

  async cancel(id, reason = 'Cancelled by user') {
    if (!id || !UUID_REGEX.test(String(id))) {
      throw new Error('Invalid job identifier.');
    }
    const { data, error } = await getClient()
      .from('jobs')
      .update({ status: 'cancelled', cancellation_reason: reason, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) {
      logDevError('jobs.cancel', error);
      throw new Error(formatApiError(error, 'Could not cancel the job.'));
    }
    if (!data) throw new Error('Job was not found or you do not have permission to cancel it.');
    return data;
  },

  async review(id, { workers, comment = '' }) {
    if (!id || !UUID_REGEX.test(String(id))) {
      throw new Error('Invalid job identifier.');
    }
    const client = getClient();
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) {
      logDevError('jobs.review.auth', authError);
      throw new Error(formatApiError(authError, 'Sign in before submitting a review.'));
    }
    if (!authData.user) throw new Error('Sign in before submitting a review.');

    const reviews = Object.entries(workers || {})
      .filter(([workerId]) => UUID_REGEX.test(String(workerId)))
      .map(([workerId, rating]) => ({
        job_id: id,
        reviewer_id: authData.user.id,
        reviewee_id: workerId,
        role: 'customer',
        rating: Number(rating),
        comment
      }));
    if (!reviews.length) throw new Error('Select a rating for each worker before submitting.');

    const { error } = await client.from('reviews').insert(reviews);
    if (error) {
      logDevError('jobs.review.insert', error);
      throw new Error(formatApiError(error, 'Could not submit your review.'));
    }
    return { success: true };
  }
  };
}

export const jobsApi = createJobsApi();
