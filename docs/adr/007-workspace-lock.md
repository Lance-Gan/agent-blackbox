# ADR 007 · 工作区写入互斥与审计追加

## 问题

在竞争同一外部记录版本的双执行器测试中，一个事务已取得工作区锁，随后请求审计链头。另一个事务已取得链头，插入事件时，外键检查需要锁定同一工作区的主键。原来的 `FOR UPDATE` 会阻塞这次检查，形成等待环。

## 决策

工作区标识不可变。所有经过 `tenant_for(..., lock=True)` 的策略、配额、授权和派发决策都通过同一行的 `FOR NO KEY UPDATE` 串行化。读取时刷新会话中可能存在的旧副本。审计链头仍由 `FOR UPDATE` 串行维护，事务中保留所有外键。审计事件引用工作区时获得的 `FOR KEY SHARE` 可以与前述工作区写锁并存。[PostgreSQL 18 的行锁冲突表](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-ROWS)给出了这些锁模式的兼容关系。

## 验证与边界

[回归测试](../../tests/test_tenant_locking.py)用两个不同连接持有工作区锁和独立的事件事务，检查事件可追加、第二个工作区写者被阻止，以及两个事件的序号和哈希链连续。旧实现可在插入事件时稳定触发锁超时。另用[双执行器测试](../../tests/test_runtime_actions.py)检查同一记录版本只会获得一次派发资格。SQLite 仍通过 `BEGIN IMMEDIATE` 串行化写入，没有 PostgreSQL 行锁。本变化消除这一个具体的等待环，其他新增的多行写入仍需检查锁顺序。
