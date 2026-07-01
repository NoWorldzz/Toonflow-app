import express from "express";
import { success, error } from "@/lib/responseFormat";
import { validateFields } from "@/middleware/middleware";
import u from "@/utils";
import { z } from "zod";
const router = express.Router();

export default router.post(
  "/",
  validateFields({
    id: z.string(),
    model: z.discriminatedUnion("type", [
      z.object({
        name: z.string(),
        modelName: z.string(),
        type: z.literal("text"),
        think: z.boolean(),
      }),
      z.object({
        name: z.string(),
        modelName: z.string(),
        type: z.literal("image"),
        mode: z.array(z.enum(["text", "singleImage", "multiReference"])),
      }),
      z.object({
        name: z.string(),
        modelName: z.string(),
        type: z.literal("video"),
        mode: z.array(
          z.union([
            z.enum(["singleImage", "startEndRequired", "endFrameOptional", "startFrameOptional", "text", "audioReference", "videoReference"]),
            z.array(z.string().regex(/^(videoReference|imageReference|audioReference):\d+$/)),
          ]),
        ),
        audio: z.union([z.literal("optional"), z.boolean()]),
        durationResolutionMap: z.array(
          z.object({
            duration: z.array(z.number()),
            resolution: z.array(z.string()),
          }),
        ),
      }),
    ]),
  }),
  async (req, res) => {
    const { id, model } = req.body;

    const vendorRow = await u.db("o_vendorConfig").where("id", id).first("models");
    let existingModels: any[] = [];

    if (vendorRow?.models) {
      existingModels = typeof vendorRow.models === "string" ? JSON.parse(vendorRow.models) : vendorRow.models;
    }

    // 去重：检查 modelName 是否已存在
    const duplicate = existingModels.find((m: any) => m.modelName === model.modelName);
    if (duplicate) {
      return res.status(400).send(error(`模型 "${model.modelName}" 已存在，请勿重复添加`));
    }

    existingModels.push(model);
    await u
      .db("o_vendorConfig")
      .where("id", id)
      .update({
        models: JSON.stringify(existingModels),
      });
    res.status(200).send(success("模型添加成功"));
  },
);
