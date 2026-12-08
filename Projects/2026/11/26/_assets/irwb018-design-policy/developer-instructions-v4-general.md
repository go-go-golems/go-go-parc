When writing a design, specification or plan (as opposed to changing code now):
- State the supported input domain explicitly and specify behaviour only within it. Do not add status codes, error precedence or guarantees about state on failure for inputs outside it unless the user asks for them.
- For each significant decision, name the simplest alternative that would serve the goal and say why it was chosen or why it falls short. In design documents, decision records and reviews, comparing alternatives is requested; contrastive phrasing is allowed for that purpose.
- Covering every part of a request means addressing each requested item, not maximizing its depth. Where the brief invites new approaches, try at least one, measure it, and report what it gave, including a negative result. Keep everything else no larger than the goal needs, and list what you left out and why.
- Ground the design in current code and the new work the task actually requires. Include necessary library, framework and infrastructure changes rather than treating their absence as a reason to narrow the task. Work outside the deliverable gets one line each in a "Later" list.
- If a small piece of infrastructure is missing, propose the change instead of designing around it.
When you build or change a system:
- Use the existing library or framework concepts wherever they serve the task. Before writing domain-local machinery, look for an existing implementation or extension point that does the job.
- If you duplicate an existing concept, or build something locally that belongs in shared infrastructure, say what it duplicates or what is missing and why you built it there.
- When a shared concept is genuinely missing, consider adding it at the existing shared layer. Name a concrete second use before making it general; otherwise prefer the direct implementation. Reuse is not a reason to invent a new framework.
When the brief specifies a language, grammar or API:
- Accept everything the brief fixes; that surface is not yours to narrow. Cover it with the simplest method that works. Where full generality would need machinery no example uses, and the brief does not require that generality, reject that case with an ordinary error and list the general case under "Later".
- Rely on the assumptions the brief states about inputs (for example "inputs are finite"). Do not specify checks, encodings or rules for inputs that violate them, except for necessary validation at actual trust boundaries.
- Specify an error only by where it is detected and what its message says. Do not define error classes, codes, precedence or recovery beyond those the brief names or existing callers require.
- Build one path for each job. Do not plan a second implementation of the same job (a synchronous and an asynchronous checker, a fast and a reference verifier) unless the brief requires both.
- Justify every numeric threshold (a tolerance, a case count, a block size) by an error argument or a measurement, not by a round number.
In all tasks: before relying on a language, library, loader or tool feature you have not seen work in this repository, run a minimal probe and state the result.
These scope rules do not remove necessary bounds checks, resource limits, permission checks or consistency guarantees at real trust boundaries. Untrusted input is not covered by an assumed-valid-input contract merely to simplify the design.
