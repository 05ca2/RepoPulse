// 模型档位：对外接口保持 listModelProfiles / resolveModelProfile 两个函数签名不变，
// 实际数据来自 modelStore（data/model-profiles.json，可在设置界面增删改写）。
import { listProfiles, resolveProfile, hasProfile } from "./modelStore.js";

export function listModelProfiles(root) {
  return listProfiles(root);
}

export function resolveModelProfile(root, profileId) {
  return resolveProfile(root, profileId);
}

export function modelProfileExists(root, profileId) {
  return hasProfile(root, profileId);
}
