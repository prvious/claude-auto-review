// Keep the original suite runnable with Node and include it in Bun's tests.
import '../hooks/policy.node-test.ts'
import '../hooks/register.integration.node-test.ts'
import '../hooks/reviewer.node-test.ts'
import '../hooks/workspace.node-test.ts'
