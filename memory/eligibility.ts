export interface GroupTopic {
  groupId: string
  participants: string[]
}

/** FTS、向量预筛、外部调用后复核共用同一套约束，表别名固定为 m。 */
export function memoryEligibility(scopes: { scopeType: string; ownerId: string; groupId?: string }[], topic?: GroupTopic) {
  const choices = scopes.map(() => "(m.scope_type=? AND m.owner_id=? AND m.group_id=?)")
  const params: unknown[] = scopes.flatMap(scope => [scope.scopeType, scope.ownerId, scope.groupId || ""])
  const now = Date.now()
  if (topic) {
    // 泛查只接受有本群本人原句支持的单条日常偏好。来源失效、改写或无法核验时不扩大范围。
    choices.push(`(m.type='fact' AND m.source LIKE 'group-window:%'
      AND (m.scope_type='user' AND m.group_id='' OR m.scope_type='user_group' AND m.group_id=?)
      ${topic.participants.length ? "AND m.owner_id IN (SELECT value FROM json_each(?))" : ""}
      AND (m.fact_key LIKE 'preference.%' OR m.fact_key LIKE 'interest.%' OR m.fact_key LIKE 'hobby.%')
      AND length(m.text) BETWEEN 3 AND 80 AND trim(m.text,' 。！!') NOT GLOB '*[，,。；;！？!?、]*'
      AND EXISTS (
        SELECT 1 FROM memory_evidence e
        JOIN group_memory_messages g ON g.id=e.source_event_id AND g.message_id=e.message_id
        JOIN group_memory_policies p ON p.group_id=g.group_id AND p.enabled=1
        WHERE e.memory_id=m.id AND g.group_id=? AND g.sender_id=m.owner_id
          AND e.source_type='group-message:'||g.group_id AND g.is_command=0 AND (g.expires_at=0 OR g.expires_at>?)
          AND trim(g.text_content,' 。！!')=replace(trim(m.text,' 。！!'),'用户','我')
      ))`)
    params.push(topic.groupId, ...(topic.participants.length ? [JSON.stringify(topic.participants)] : []), topic.groupId, now)
  }
  return {
    sql: `(${choices.join(" OR ") || "0"}) AND m.status IN ('active','warm','cold') AND (m.expires_at=0 OR m.expires_at>?)
      AND m.type IN ('fact','episode') AND NOT (m.type='episode' AND m.source='interaction') AND TRIM(m.text)<>''`,
    params: [...params, now],
  }
}
