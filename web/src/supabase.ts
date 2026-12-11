import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string
const key = import.meta.env.VITE_SUPABASE_KEY as string
export const configured = Boolean(url && key)
export const supabase = createClient(url || 'https://example.supabase.co', key || 'missing')

export type Zone = { id: string; name: string; world: string; x1: number; z1: number; x2: number; z2: number; owner_alias: string | null; trusted_aliases: string[]; note: string | null }
export type BlockEvent = { id: number; happened_at: string; alias: string; action: string; block: string; x: number; y: number; z: number; world: string; zone_id: string | null; violation: boolean }
export type Incident = { id: string; created_at: string; alias: string; zone_name: string | null; level: number; summary: string; status: string }
export type Action = { id: string; created_at: string; incident_id: string | null; alias: string; kind: string; duration_s: number | null; status: string; requested_by: string; note: string | null; executed_at: string | null; result: string | null }
export type OfficerStatus = { online: boolean; server_state: string | null; last_poll: string | null; enforce: boolean; updated_at: string }
