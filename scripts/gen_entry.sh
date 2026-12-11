#!/bin/bash
# 生成「gov.cn 入口 → 本站 portal」的投放链接
# 用法: ./gen_entry.sh [目标URL] [条数]
TARGET="${1:-https://hzx188.cc/api/portal/RKKUdm4O}"
COUNT="${2:-20}"

ENC=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "$TARGET")

ENTRIES=(
  "https://zwfw.shaanxi.gov.cn/capi/auth/logout?redirectUrl="
  "https://zwfw.weinan.gov.cn/capi/auth/logout?redirectUrl="
)

for i in $(seq 0 $((COUNT-1))); do
  base="${ENTRIES[$((i % 2))]}"
  echo "${base}${ENC}"
done
