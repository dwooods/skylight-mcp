import { attributesOf } from "../api/endpoints/shape.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  getRewards,
  getRewardPoints,
  createReward,
  updateReward,
  deleteReward,
  redeemReward,
  unredeemReward,
  adjustRewardPoints,
  assertRewardId,
  rewardProfileId,
} from "../api/endpoints/rewards.js";
import { readBackUntil } from "../api/endpoints/source-calendars.js";
import type { RewardResource } from "../api/types.js";
import { resolveProfile, getCategories } from "../api/endpoints/categories.js";
import { formatErrorForMcp } from "../utils/errors.js";
import { formatAttribute } from "../utils/redact.js";

export function registerRewardTools(server: McpServer): void {
  // get_rewards tool
  server.tool(
    "get_rewards",
    `Get available rewards that can be redeemed with reward points.

For family gamification - shows rewards that family members can earn.

Use this to answer:
- "What rewards can we redeem?"
- "What can the kids earn?"
- "Show available rewards"

Lists the rewards that can be redeemed now. With redeemedSince it lists the ones already redeemed since then instead.`,
    {
      redeemedSince: z
        .string()
        .optional()
        .describe("List the rewards redeemed after this date instead (ISO datetime)"),
    },
    async ({ redeemedSince }) => {
      try {
        const rewards = await getRewards({
          redeemedAtMin: redeemedSince,
        });

        if (rewards.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No rewards found.",
              },
            ],
          };
        }

        const rewardList = rewards
          .map((reward) => {
            const parts = [`- Reward (ID: ${reward.id})`];

            const attrs = reward.attributes;
            for (const [key, value] of Object.entries(attrs)) {
              if (value !== null && value !== undefined) {
                parts.push(`  ${key}: ${formatAttribute(key, value)}`);
              }
            }

            return parts.join("\n");
          })
          .join("\n\n");

        return {
          content: [
            {
              type: "text" as const,
              text: `Available rewards:\n\n${rewardList}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // get_reward_points tool
  server.tool(
    "get_reward_points",
    `Get reward points balance for family members.

Shows how many reward points each family member has earned.

Use this to answer:
- "How many points does [name] have?"
- "Show reward points balance"
- "Who has the most points?"`,
    {},
    async () => {
      try {
        const points = await getRewardPoints();

        if (points.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No reward points found.",
              },
            ],
          };
        }

        // All categories, not only profile-linked ones: points can belong to non-profile categories.
        const categories = await getCategories();
        const nameOf = new Map(categories.filter((c) => c.attributes.label).map((c) => [c.id, String(c.attributes.label)]));
        const pointsList = points
          .map((point) => {
            const attrs = attributesOf(point);
            const categoryId = attrs.category_id != null ? String(attrs.category_id) : null;
            const who = categoryId ? (nameOf.get(categoryId) ?? `unknown profile (${categoryId})`) : "unknown profile";
            const parts = [`- ${who}`];
            if (attrs.current_point_balance != null) parts.push(`  Current balance: ${attrs.current_point_balance}`);
            if (attrs.lifetime_points_earned != null) parts.push(`  Lifetime earned: ${attrs.lifetime_points_earned}`);
            for (const [key, value] of Object.entries(attrs)) {
              if (["category_id", "current_point_balance", "lifetime_points_earned"].includes(key)) continue;
              if (value !== null && value !== undefined) parts.push(`  ${key}: ${formatAttribute(key, value)}`);
            }
            return parts.join("\n");
          })
          .join("\n\n");

        return {
          content: [
            {
              type: "text" as const,
              text: `Reward points:\n\n${pointsList}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // create_reward tool
  server.tool(
    "create_reward",
    `Create a new reward that can be redeemed with points (Plus subscription required).

Use this when:
- Adding a new reward: "Create a reward for 30 minutes of screen time"
- Setting up family incentives: "Add a pizza night reward worth 100 points"

Parameters:
- name (required): Reward name (e.g., "30 min Screen Time")
- pointValue (required): Points needed to redeem this reward
- description: Additional details about the reward
- emojiIcon: Emoji to display with the reward
- assignee (required): Family member's exact profile name. Skylight rejects a reward with no profile (HTTP 422)
- respawnOnRedemption: If true, reward can be redeemed multiple times

Returns: The created reward details.`,
    {
      name: z.string().describe("Reward name (e.g., '30 min Screen Time')"),
      pointValue: z.number().describe("Points needed to redeem this reward"),
      description: z.string().optional().describe("Additional details about the reward"),
      emojiIcon: z.string().optional().describe("Emoji for the reward (e.g., '🎮')"),
      assignee: z.string().describe("Family member's exact profile name. Required."),
      respawnOnRedemption: z.boolean().optional().default(false).describe("Can be redeemed multiple times"),
    },
    async ({ name, pointValue, description, emojiIcon, assignee, respawnOnRedemption }) => {
      try {
        const categoryIds = [(await resolveProfile(assignee)).id];

        const [reward] = await createReward({
          name,
          pointValue,
          description,
          emojiIcon,
          categoryIds,
          respawnOnRedemption,
        });

        return {
          content: [
            {
              type: "text" as const,
              text: `Created reward "${name}" worth ${pointValue} points (ID: ${reward.id})`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // update_reward tool
  server.tool(
    "update_reward",
    `Update an existing reward (Plus subscription required).

Use this when:
- Changing point value: "Make the screen time reward cost 50 points"
- Updating reward details: "Add a description to the pizza reward"

Parameters:
- rewardId (required): ID of the reward (from get_rewards)
- name: New reward name
- pointValue: New point cost
- description: Updated description
- emojiIcon: Updated emoji

Returns: The updated reward details.`,
    {
      rewardId: z.string().describe("ID of the reward to update"),
      name: z.string().optional().describe("New reward name"),
      pointValue: z.number().optional().describe("New point cost"),
      description: z.string().nullable().optional().describe("Updated description (null to clear)"),
      emojiIcon: z.string().nullable().optional().describe("Updated emoji (null to clear)"),
      respawnOnRedemption: z.boolean().optional().describe("Can be redeemed multiple times"),
    },
    async ({ rewardId, name, pointValue, description, emojiIcon, respawnOnRedemption }) => {
      try {
        const updates: Parameters<typeof updateReward>[1] = {};
        if (name !== undefined) updates.name = name;
        if (pointValue !== undefined) updates.pointValue = pointValue;
        if (description !== undefined) updates.description = description;
        if (emojiIcon !== undefined) updates.emojiIcon = emojiIcon;
        if (respawnOnRedemption !== undefined) updates.respawnOnRedemption = respawnOnRedemption;

        if (Object.keys(updates).length === 0) throw new Error("Nothing to change: give at least one new value.");

        const reward = await updateReward(await openReward(assertRewardId(rewardId.trim())), updates);

        return {
          content: [
            {
              type: "text" as const,
              text: `Updated reward (ID: ${reward.id})`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // delete_reward tool
  server.tool(
    "delete_reward",
    `Delete a reward (Plus subscription required).

Use this when:
- Removing an old reward
- Cleaning up unused rewards

Parameters:
- rewardId (required): ID of the reward to delete (from get_rewards)
- confirm: must be true to delete; without it nothing is deleted and a preview is returned.

Note: This permanently removes the reward.`,
    {
      rewardId: z.string().describe("ID of the reward to delete"),
      confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned"),
    },
    async ({ rewardId, confirm }) => {
      try {
        if (!confirm) {
          return {
            content: [{ type: "text" as const, text: `Preview only, nothing deleted. Would permanently delete reward ${rewardId}. Call again with confirm: true after the user says yes.` }],
          };
        }
        await deleteReward(assertRewardId(rewardId.trim()));
        return {
          content: [
            {
              type: "text" as const,
              text: `Deleted reward (ID: ${rewardId})`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // redeem_reward tool
  server.tool(
    "redeem_reward",
    `Redeem a reward using the stars of the person it belongs to (Plus subscription required).

Use this when:
- A family member wants to cash in points: "Redeem the screen time reward for Johnny"
- Claiming an earned reward

Parameters:
- rewardId (required): ID of the reward to redeem (from get_rewards)
- assignee: the person redeeming it. Only a check: a reward belongs to one person, and nobody else's stars can pay for it.

Refused when the person has too few stars. A reward that renews comes back under a NEW id, so read get_rewards again before redeeming it a second time. unredeem_reward undoes it.

Returns: The redeemed reward and the stars left.`,
    {
      rewardId: z.string().describe("ID of the reward to redeem"),
      assignee: z.string().optional().describe("The person the reward belongs to, as a check"),
    },
    async ({ rewardId, assignee }) => {
      try {
        const id = assertRewardId(rewardId.trim());
        const wanted = assignee ? (await resolveProfile(assignee)).id : undefined;
        const reward = await openReward(id);
        const profile = rewardProfileId(reward);
        const name = String(reward.attributes.name ?? id);
        if (wanted !== undefined && profile !== wanted) throw new Error(`"${name}" is not ${assignee}'s reward. Nothing was redeemed.`);
        const cost = Number(reward.attributes.point_value ?? 0);
        const before = profile === null ? null : await balanceOf(profile);
        if (before !== null && before < cost) throw new Error(`"${name}" costs ${stars(cost)} and there are only ${stars(before)}. Nothing was redeemed.`);
        await redeemReward(id);
        const renews = reward.attributes.respawn_on_redemption === true ? " It renews: get_rewards shows it again under a new ID." : "";
        return {
          content: [{ type: "text" as const, text: `Redeemed "${name}" (ID: ${id})${assignee ? ` for ${assignee}` : ""} for ${stars(cost)}${before === null ? "" : `, ${stars(before - cost)} left`}.${renews}` }],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // unredeem_reward tool
  server.tool(
    "unredeem_reward",
    `Undo a reward redemption from the last 30 days and give the stars back (Plus subscription required).

Use this when:
- A redemption was made by mistake
- Undoing a reward claim

Parameters:
- rewardId (required): ID of the redeemed reward (get_rewards with redeemedSince lists them)

Returns: The reward that is open again.`,
    {
      rewardId: z.string().describe("ID of the redeemed reward"),
    },
    async ({ rewardId }) => {
      try {
        const id = assertRewardId(rewardId.trim());
        const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
        const reward = (await getRewards({ redeemedAtMin: since })).find((r) => String(r.id) === id);
        if (!reward) throw new Error(`No reward with ID ${id} was redeemed in the last 30 days. Nothing was changed.`);
        await unredeemReward(id);
        return {
          content: [{ type: "text" as const, text: `Undid the redemption of "${String(reward.attributes.name ?? id)}" (ID: ${id}); ${stars(Number(reward.attributes.point_value ?? 0))} went back.` }],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // adjust_stars tool
  server.tool(
    "adjust_stars",
    `Give a family member stars, or take some away (Plus subscription required).

Use this when:
- "Give Johnny 2 stars for helping"
- "Take a star off"

Only when the user asked for it, for that person and that number. Each call counts: calling twice adds twice. If a call fails, read get_reward_points before trying again. A balance is never taken below zero. Taking stars away also lowers the lifetime total.

Parameters:
- assignee (required): the person's exact profile name
- stars (required): how many to add, or a negative number to take away (-1000 to 1000)

Returns: The balance before and after, read back from Skylight.`,
    {
      assignee: z.string().describe("Family member's exact profile name"),
      stars: z.number().int().min(-1000).max(1000).describe("Stars to add; negative takes them away"),
    },
    async ({ assignee, stars: by }) => {
      try {
        if (by === 0) throw new Error("stars is 0, so there is nothing to change.");
        const { id } = await resolveProfile(assignee);
        const before = await balanceOf(id);
        if (before === null) throw new Error(`Skylight shows no star balance for ${assignee}. Nothing was changed.`);
        const after = before + by;
        if (after < 0) throw new Error(`${assignee} has only ${stars(before)}. Nothing was changed.`);
        await adjustRewardPoints(id, by);
        const back = await readBackUntil(() => balanceOf(id), (b) => b === after);
        if (!back.ok) throw new Error(`Skylight accepted the change, but ${assignee}'s balance reads ${back.value ?? "unknown"}, not ${after}. Check get_reward_points before trying again.`);
        return { content: [{ type: "text" as const, text: `${by > 0 ? `Gave ${assignee} ${stars(by)}` : `Took ${stars(-by)} from ${assignee}`}. Balance ${before} before, ${after} now. Confirmed by reading it back.` }] };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );
}

const stars = (n: number): string => `${n} star${n === 1 ? "" : "s"}`;

/** A reward that can be redeemed or changed now. */
async function openReward(id: string): Promise<RewardResource> {
  const reward = (await getRewards()).find((r) => String(r.id) === id);
  if (!reward) throw new Error(`No open reward with ID ${id}. A reward that renews gets a new ID each time it is redeemed: read get_rewards again. Nothing was changed.`);
  return reward;
}

async function balanceOf(profileId: string): Promise<number | null> {
  const row = (await getRewardPoints()).map(attributesOf).find((a) => String(a.category_id) === profileId);
  return typeof row?.current_point_balance === "number" ? row.current_point_balance : null;
}
