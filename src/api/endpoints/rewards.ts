import { resourceList } from "./shape.js";
import { getClient } from "../client.js";
import type {
  RewardsResponse,
  RewardResource,
  RewardResponse,
  RewardPointsResponse,
  RewardPointResource,
} from "../types.js";

export interface GetRewardsOptions {
  redeemedAtMin?: string;
}

/**
 * Rewards that can be redeemed now or, with `redeemedAtMin`, the ones redeemed since then (seen live 2026-12-22:
 * each read leaves the other kind out).
 */
export async function getRewards(options: GetRewardsOptions = {}): Promise<RewardResource[]> {
  const client = getClient();
  const response = await client.get<RewardsResponse>(
    "/api/frames/{frameId}/rewards",
    {
      redeemed_at_min: options.redeemedAtMin,
    }
  );
  return response.data ?? [];
}

/**
 * Get reward points for family members
 */
export async function getRewardPoints(): Promise<RewardPointResource[]> {
  const client = getClient();
  const response = await client.get<RewardPointsResponse>(
    "/api/frames/{frameId}/reward_points"
  );
  return resourceList<RewardPointResource>(response, "reward points");
}

export interface CreateRewardOptions {
  name: string;
  pointValue: number;
  description?: string;
  emojiIcon?: string;
  /** Profile (category) ids. The API requires at least one: without it Skylight answers 422 "Category ids is required." */
  categoryIds: string[];
  respawnOnRedemption?: boolean;
}

/**
 * Create a reward: `POST /rewards` with a flat body (captured from the web app, success case, 201).
 * Skylight returns an array, one reward per profile.
 */
export async function createReward(options: CreateRewardOptions): Promise<RewardResource[]> {
  const client = getClient();
  const body: Record<string, unknown> = {
    name: options.name,
    point_value: options.pointValue,
    respawn_on_redemption: options.respawnOnRedemption ?? false,
    category_ids: options.categoryIds,
  };
  if (options.description !== undefined) body.description = options.description;
  if (options.emojiIcon !== undefined) body.emoji_icon = options.emojiIcon;

  const response = await client.request<{ data?: RewardResource[] }>("/api/frames/{frameId}/rewards", {
    method: "POST",
    body,
  });
  const created = response.data ?? [];
  if (created.length === 0) throw new Error("Skylight accepted the reward but returned no reward; check get_rewards before retrying.");
  return created;
}

export interface UpdateRewardOptions {
  name?: string;
  pointValue?: number;
  description?: string | null;
  emojiIcon?: string | null;
  respawnOnRedemption?: boolean;
}

/** The profile a reward belongs to. */
export function rewardProfileId(reward: RewardResource): string | null {
  const id = reward.relationships?.category?.data?.id;
  return id === undefined || id === null ? null : String(id);
}

/**
 * Update a reward: PATCH with the whole flat form, as the web app sends it (captured 2026-12-22, 200). What is
 * not being changed is sent back as it is now, so `existing` must be a fresh read.
 */
export async function updateReward(existing: RewardResource, options: UpdateRewardOptions): Promise<RewardResource> {
  const a = existing.attributes;
  const profile = rewardProfileId(existing);
  if (profile === null) throw new Error("Skylight did not say who this reward is for, so it cannot be changed here. Nothing was changed.");
  const response = await getClient().request<RewardResponse>(`/api/frames/{frameId}/rewards/${assertRewardId(existing.id)}`, {
    method: "PATCH",
    body: {
      name: options.name ?? a.name,
      description: options.description !== undefined ? options.description : (a.description ?? null),
      point_value: options.pointValue ?? a.point_value,
      emoji_icon: options.emojiIcon !== undefined ? options.emojiIcon : (a.emoji_icon ?? null),
      respawn_on_redemption: options.respawnOnRedemption ?? a.respawn_on_redemption === true,
      category_id: profile,
    },
  });
  return response.data;
}

/** Reward ids are numeric. Validate before one ever reaches a URL path. */
export function assertRewardId(id: string): string {
  if (!/^\d{1,20}$/.test(id)) throw new Error("Reward ID must be numeric (see get_rewards).");
  return id;
}

/**
 * Delete a reward
 */
export async function deleteReward(rewardId: string): Promise<void> {
  const client = getClient();
  await client.request(`/api/frames/{frameId}/rewards/${rewardId}`, {
    method: "DELETE",
  });
}

/**
 * Redeem a reward: a POST with no body (captured 2026-12-22, 200). The stars come from the profile the reward
 * belongs to; there is no field for anyone else. A reward that renews comes back as a new one with a new id.
 */
export async function redeemReward(rewardId: string): Promise<RewardResource> {
  const response = await getClient().request<RewardResponse>(`/api/frames/{frameId}/rewards/${assertRewardId(rewardId)}/redeem`, { method: "POST" });
  return response.data;
}

/** Undo a redemption: a POST with no body (captured 2026-12-22, 200). The stars come back. */
export async function unredeemReward(rewardId: string): Promise<RewardResource> {
  const response = await getClient().request<RewardResponse>(`/api/frames/{frameId}/rewards/${assertRewardId(rewardId)}/unredeem`, { method: "POST" });
  return response.data;
}

/**
 * Give a profile stars, or take some away with a negative number (captured 2026-12-22, 201). Skylight's answer
 * lists other profiles, not the one changed, so read the balance back. It lets a balance go below zero, and
 * sending the same request twice counts twice.
 */
export async function adjustRewardPoints(categoryId: string, points: number): Promise<void> {
  await getClient().request("/api/frames/{frameId}/reward_points", { method: "POST", body: { category_ids: [categoryId], points } });
}
