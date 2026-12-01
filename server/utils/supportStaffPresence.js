// Human support is answered only by super administrators. They count as online
// while their account was active recently, the same 5-minute window the user
// directory uses for its "在线" status.
export const STAFF_ONLINE_WINDOW_SECONDS = 300;

/** SQL boolean (0/1) telling whether any enabled super administrator is online. */
export const STAFF_ONLINE_SQL = `EXISTS (
    SELECT 1 FROM users staff
    WHERE staff.role = 'super_admin' AND staff.is_disabled = 0
      AND CAST(strftime('%s', COALESCE(staff.last_seen_at, staff.last_login_at)) AS INTEGER)
          >= CAST(strftime('%s', 'now') AS INTEGER) - ${STAFF_ONLINE_WINDOW_SECONDS}
)`;

export const HANDOFF_ONLINE_NOTICE = '已转接人工客服，请稍候。你可以继续补充信息。';
export const HANDOFF_OFFLINE_NOTICE = '已转接人工客服，但当前人工客服不在线，暂时无法即时回复。请先在这里把问题补充完整（账号、出错的步骤、截图等），客服上线后会查看并回复你。';
