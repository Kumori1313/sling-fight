import { createClient, type User } from '@supabase/supabase-js';
import type { Player } from '../game/types.ts';

export const GAME = 'sling-fight';
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const supabase = url && key ? createClient(url, key, {
  auth: { storageKey: 'game-hub-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
}) : null;

export type Member = { user_id: string; display_name: string; seat: number; connected: boolean };
export type Result = { winners: number[]; scores: (Player & { kills: number; deaths: number })[] };
export type Room = {
  id: string;
  host_id: string;
  title: string;
  status: 'waiting' | 'playing' | 'closed' | 'finished';
  round: number;
  capacity: number;
  join_code: string | null;
  reason: string | null;
  members: Member[];
  sling_result: Result | null;
};
export type Summary = { id: string; title: string; player_count: number; capacity: number };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: string | null): value is string => !!value && uuid.test(value);
const connectionKey = 'sling-fight-connection';
const saved = sessionStorage.getItem(connectionKey);
export const connection = isId(saved) ? saved : crypto.randomUUID();
sessionStorage.setItem(connectionKey, connection);

export async function restoreGuest(): Promise<User | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) return null;
  const verified = await supabase.auth.getUser();
  if (verified.error) {
    if (verified.error.status === 401 || verified.error.status === 403 || verified.error.name === 'AuthSessionMissingError') {
      await supabase.auth.signOut({ scope: 'local' });
      return null;
    }
    throw verified.error;
  }
  return verified.data.user;
}

export async function signIn(value: string) {
  const name = value.trim();
  if (!name || [...name].length > 24 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(value)) {
    throw new Error('Enter a printable display name of up to 24 characters.');
  }
  const response = await supabase!.auth.signInAnonymously({ options: { data: { display_name: name } } });
  if (response.error) throw response.error;
  if (!response.data.user) throw new Error('Guest sign-in did not complete.');
  return response.data.user;
}

type RoomAction = 'create' | 'join' | 'join_code' | 'current' | 'snapshot' | 'heartbeat' | 'leave' | 'start';
export async function roomAction(action: RoomAction, lobby: string | null = null, args: Record<string, unknown> = {}): Promise<Room | null> {
  const { data, error } = await supabase!.rpc('room_action', {
    p_action: action, p_lobby: lobby, p_connection: connection, p_game: GAME, ...args,
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  if (typeof data === 'string') return roomAction('heartbeat', data);
  return data as Room | null;
}

export async function catalogEnabled() {
  const { data, error } = await supabase!.from('game_catalog').select('playable').eq('id', GAME).maybeSingle();
  if (error) throw error;
  return data?.playable === true;
}

export async function listRooms(): Promise<Summary[]> {
  const { data, error } = await supabase!.from('lobby_summaries').select('id,title,player_count,capacity')
    .eq('game_id', GAME).eq('status', 'waiting').gt('host_expires_at', new Date().toISOString())
    .order('created_at', { ascending: false }).limit(32);
  if (error) throw error;
  return data ?? [];
}
