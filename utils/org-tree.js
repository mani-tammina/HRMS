/**
 * Org Tree Hierarchy Helpers
 * Traverses employees.reporting_manager_id safely (cycle-guarded).
 */

/**
 * Returns ordered array of ancestor manager IDs above employeeId: [L1, L2, ...]
 */
async function getAncestorManagerIds(c, employeeId, maxDepth = 20) {
  const ancestors = [];
  const visited = new Set([Number(employeeId)]);
  let currentId = Number(employeeId);

  for (let i = 0; i < maxDepth; i++) {
    const [rows] = await c.query(
      "SELECT reporting_manager_id FROM employees WHERE id = ? LIMIT 1",
      [currentId]
    );
    const mgrId = rows[0]?.reporting_manager_id ? Number(rows[0].reporting_manager_id) : null;
    if (!mgrId || visited.has(mgrId)) break;
    visited.add(mgrId);
    ancestors.push(mgrId);
    currentId = mgrId;
  }

  return ancestors;
}

/**
 * Returns all subordinate employee IDs at any depth below managerId in the Org Tree.
 */
async function getSubordinateEmployeeIds(c, managerId, onlyWorking = true) {
  const query = onlyWorking
    ? "SELECT id, reporting_manager_id FROM employees WHERE EmploymentStatus = 'Working'"
    : "SELECT id, reporting_manager_id FROM employees";
  const [rows] = await c.query(query);

  const childrenMap = new Map();
  for (const r of rows) {
    const mgr = r.reporting_manager_id ? Number(r.reporting_manager_id) : null;
    if (!mgr) continue;
    if (!childrenMap.has(mgr)) childrenMap.set(mgr, []);
    childrenMap.get(mgr).push(Number(r.id));
  }

  const visited = new Set([Number(managerId)]);
  const queue = [Number(managerId)];
  const subordinates = [];

  while (queue.length > 0) {
    const curr = queue.shift();
    const direct = childrenMap.get(curr) || [];
    for (const childId of direct) {
      if (!visited.has(childId)) {
        visited.add(childId);
        subordinates.push(childId);
        queue.push(childId);
      }
    }
  }

  return subordinates;
}

module.exports = {
  getAncestorManagerIds,
  getSubordinateEmployeeIds,
};
