// Prints what the sidebar detects in each folder given: the project, its workspaces and their run targets.
// node --import ./loader.mjs detect.mjs <folder>...
import { makeEngine } from './engine.mjs'

const { Host } = await import('./out/hooks/host.js')
const { detectProject, findDrift } = await import('./out/hooks/detect.js')
const host = new Host(makeEngine({ pluginRoot: new URL('../..', import.meta.url).pathname }))
for (const cwd of process.argv.slice(2)) {
  const started = Date.now()
  const project = await detectProject(host, cwd, 'harness')
  console.log(`\n### ${cwd} (${Date.now() - started} ms)`)
  if (project === null) {
    console.log('no Java project')
    continue
  }
  console.log(`${project.kind} "${project.name}" links=${project.links.map(link => link.label).join(',')} other=${project.otherFolders.length}`)
  for (const workspace of project.workspaces) {
    console.log(`  ${workspace.label} [${workspace.buildTool}] mc=${workspace.mcVersion} java=${workspace.javaVersion} gradle=${workspace.gradleVersion} loaders=${workspace.loaders} own=${workspace.ownPackages}`)
    for (const target of workspace.targets) {
      console.log(`     - ${target.label} (${target.source}) input=${target.readsInput} game=${target.isGame} :: ${target.argv.slice(2).join(' ')}`)
    }
  }
  console.log('  drift:', JSON.stringify(findDrift(project.workspaces)))
}
