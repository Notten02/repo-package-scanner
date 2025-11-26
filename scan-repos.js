const fs = require('fs');
const path = require('path');
const https = require('https');

// Rate limit tracking
let rateLimitRemaining = 5000;
let rateLimitReset = 0;

// Verbose mode flag
let verboseMode = false;

// Parse CSV file
function parseCSV(filePath) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n').slice(1); // Skip header
    const packages = new Map();
    
    lines.forEach(line => {
        if (!line.trim()) return;
        const [packageName, version] = line.split(',').map(s => s.trim());
        if (packageName) {
            packages.set(packageName, version || '');
        }
    });
    
    return packages;
}

// Wait until rate limit resets
async function waitForRateLimit() {
    const now = Math.floor(Date.now() / 1000);
    const waitTime = rateLimitReset - now;
    
    if (waitTime > 0) {
        const resetDate = new Date(rateLimitReset * 1000);
        const waitMinutes = Math.ceil(waitTime / 60);
        
        console.log('\n' + '⚠️ '.repeat(40));
        console.log('RATE LIMIT REACHED');
        console.log('⚠️ '.repeat(40));
        console.log(`Current time: ${new Date().toLocaleString()}`);
        console.log(`Reset time: ${resetDate.toLocaleString()}`);
        console.log(`Waiting ${waitMinutes} minute(s) (${waitTime} seconds) for rate limit to reset...`);
        console.log('⚠️ '.repeat(40) + '\n');
        
        await new Promise(resolve => setTimeout(resolve, waitTime * 1000 + 1000)); // Add 1 extra second
        console.log('✅ Rate limit reset! Resuming scan...\n');
    }
}

// Check and handle rate limit before making request
async function checkRateLimit() {
    if (rateLimitRemaining <= 50) { // Keep buffer of 50 requests
        await waitForRateLimit();
    }
}

// GitHub API request helper
function githubRequest(url, token) {
    return new Promise((resolve, reject) => {
        const options = {
            headers: {
                'User-Agent': 'Node.js',
                'Accept': 'application/vnd.github.v3+json'
            }
        };
        
        if (token) {
            options.headers['Authorization'] = `token ${token}`;
        }
        
        if (verboseMode) {
            console.log(`  [API Call] ${url}`);
        }
        
        https.get(url, options, (res) => {
            // Update rate limit info from headers
            if (res.headers['x-ratelimit-remaining']) {
                rateLimitRemaining = parseInt(res.headers['x-ratelimit-remaining']);
            }
            if (res.headers['x-ratelimit-reset']) {
                rateLimitReset = parseInt(res.headers['x-ratelimit-reset']);
            }
            
            // Log rate limit info in verbose mode
            if (verboseMode && rateLimitRemaining !== null) {
                const resetDate = new Date(rateLimitReset * 1000);
                console.log(`  [Rate Limit: ${rateLimitRemaining} requests remaining, resets at ${resetDate.toLocaleTimeString()}]`);
            }
            
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                if (res.statusCode === 200) {
                    resolve(JSON.parse(data));
                } else {
                    reject(new Error(`HTTP ${res.statusCode}: ${data}`));
                }
            });
        }).on('error', reject);
    });
}

// Get authenticated user's repositories
async function getUserRepos(token) {
    const repos = [];
    let page = 1;
    
    while (true) {
        await checkRateLimit();
        const url = `https://api.github.com/user/repos?per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`;
        const data = await githubRequest(url, token);
        
        if (data.length === 0) break;
        repos.push(...data);
        page++;
    }
    
    return repos;
}

// Get organization repositories
async function getOrgRepos(org, token) {
    const repos = [];
    let page = 1;
    
    while (true) {
        await checkRateLimit();
        const url = `https://api.github.com/orgs/${org}/repos?per_page=100&page=${page}&type=all`;
        const data = await githubRequest(url, token);
        
        if (data.length === 0) break;
        repos.push(...data);
        page++;
    }
    
    return repos;
}

// Get repository default branch
async function getDefaultBranch(owner, repo, token) {
    try {
        await checkRateLimit();
        const url = `https://api.github.com/repos/${owner}/${repo}`;
        const data = await githubRequest(url, token);
        return data.default_branch;
    } catch (error) {
        console.error(`Error getting default branch for ${owner}/${repo}:`, error.message);
        return 'main'; // Fallback to 'main'
    }
}

// Get full repository tree using git/trees API
async function getRepositoryTree(owner, repo, token) {
    try {
        // First get the default branch
        const defaultBranch = await getDefaultBranch(owner, repo, token);
        
        await checkRateLimit();
        // Get the tree recursively (full repository structure in one call)
        const url = `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`;
        const data = await githubRequest(url, token);
        return data.tree || [];
    } catch (error) {
        console.error(`Error getting repository tree for ${owner}/${repo}:`, error.message);
        return [];
    }
}

// Search for package.json files in repository tree
function findPackageJsonInTree(tree, owner, repo) {
    const packageJsonFiles = [];
    
    for (const item of tree) {
        // Check if file is named package.json
        if (item.type === 'blob' && item.path.endsWith('package.json')) {
            packageJsonFiles.push({
                path: item.path,
                sha: item.sha,
                owner: owner,
                repo: repo
            });
        }
    }
    
    return packageJsonFiles;
}

// Get package.json content from GitHub API
async function getPackageJsonContent(owner, repo, path, token) {
    try {
        await checkRateLimit();
        const url = `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(path)}`;
        const response = await githubRequest(url, token);
        
        // GitHub API returns file content as base64 encoded
        if (response.encoding === 'base64' && response.content) {
            // Decode base64 content
            const buffer = Buffer.from(response.content, 'base64');
            let data = buffer.toString('utf-8');
            
            return parsePackageJson(data);
        } else {
            throw new Error('Unexpected response format from GitHub API');
        }
    } catch (error) {
        throw new Error(`Failed to fetch file: ${error.message}`);
    }
}

// Parse package.json with robust error handling
function parsePackageJson(data) {
    // Remove BOM (Byte Order Mark) if present
    if (data.charCodeAt(0) === 0xFEFF) {
        data = data.slice(1);
    }
    
    // Trim whitespace
    data = data.trim();
    
    // Check if data has line numbers (format: "1.{", "2.  \"name\"", etc.)
    const lines = data.split('\n');
    const firstLine = lines[0].trim();
    
    // Detect if first line starts with number followed by period
    if (/^\d+\./.test(firstLine)) {
        // Remove line numbers from each line
        data = lines.map(line => {
            return line.replace(/^\d+\./, '');
        }).join('\n').trim();
    }
    
    // Remove trailing dots or commas
    while (data.endsWith('.') || data.endsWith(',')) {
        data = data.slice(0, -1).trim();
    }
    
    // Handle multiple JSON objects or extra content after valid JSON
    let parsed;
    try {
        parsed = JSON.parse(data);
    } catch (parseError) {
        // If parsing fails due to extra content, try to extract first valid JSON
        if (parseError.message.includes('after JSON')) {
            // Find the end of the first valid JSON object/array
            let depth = 0;
            let inString = false;
            let escape = false;
            let endPos = -1;
            
            for (let i = 0; i < data.length; i++) {
                const char = data[i];
                
                if (escape) {
                    escape = false;
                    continue;
                }
                
                if (char === '\\') {
                    escape = true;
                    continue;
                }
                
                if (char === '"' && !escape) {
                    inString = !inString;
                    continue;
                }
                
                if (!inString) {
                    if (char === '{' || char === '[') {
                        depth++;
                    } else if (char === '}' || char === ']') {
                        depth--;
                        if (depth === 0) {
                            endPos = i + 1;
                            break;
                        }
                    }
                }
            }
            
            if (endPos > 0) {
                const cleanedData = data.substring(0, endPos).trim();
                parsed = JSON.parse(cleanedData);
            } else {
                throw parseError;
            }
        } else {
            throw parseError;
        }
    }
    
    return parsed;
}

// Check if package.json contains any vulnerable packages
function checkDependencies(packageJson, vulnerablePackages) {
    const found = [];
    const allDeps = {
        ...packageJson.dependencies,
        ...packageJson.devDependencies,
        ...packageJson.peerDependencies,
        ...packageJson.optionalDependencies
    };
    
    for (const [pkg, version] of Object.entries(allDeps || {})) {
        if (vulnerablePackages.has(pkg)) {
            found.push({
                package: pkg,
                installedVersion: version,
                vulnerableVersions: vulnerablePackages.get(pkg)
            });
        }
    }
    
    return found;
}

// Main function
async function scanRepositories() {
    console.log('GitHub Repository Scanner for Vulnerable Packages\n');
    
    // Parse command line arguments
    const args = process.argv.slice(2);
    
    // Check for -v flag
    if (args.includes('-v')) {
        verboseMode = true;
        args.splice(args.indexOf('-v'), 1);
        console.log('Verbose mode enabled\n');
    }
    
    // Get organization from command line argument
    const org = args[0];
    if (!org) {
        console.error('ERROR: Organization name required!');
        console.error('Usage: node scan-repos.js <organization-name> <csv-file> [-v]');
        console.error('Example: node scan-repos.js my-org-name vulnerabilities.csv');
        console.error('Example: node scan-repos.js my-org-name vulnerabilities.csv -v');
        console.error('\nOptions:');
        console.error('  -v    Enable verbose mode (show API calls and rate limit info)');
        process.exit(1);
    }
    
    // Get CSV file from command line argument
    const csvFile = args[1];
    if (!csvFile) {
        console.error('ERROR: CSV file required!');
        console.error('Usage: node scan-repos.js <organization-name> <csv-file> [-v]');
        console.error('Example: node scan-repos.js my-org-name vulnerabilities.csv');
        process.exit(1);
    }
    
    // Read GitHub token from token.txt file
    const tokenPath = path.join(__dirname, 'token.txt');
    let token;
    try {
        token = fs.readFileSync(tokenPath, 'utf-8').trim();
        if (!token) {
            throw new Error('Token file is empty');
        }
    } catch (error) {
        console.error('ERROR: Unable to read GitHub token from token.txt!');
        console.error('Please create a token.txt file in the same directory with your GitHub token.');
        console.error(`Expected location: ${tokenPath}`);
        process.exit(1);
    }
    
    // Parse vulnerable packages
    const csvPath = path.isAbsolute(csvFile) ? csvFile : path.join(__dirname, csvFile);
    if (!fs.existsSync(csvPath)) {
        console.error(`ERROR: CSV file not found: ${csvPath}`);
        process.exit(1);
    }
    console.log(`Loading vulnerable packages from ${csvPath}...`);
    const vulnerablePackages = parseCSV(csvPath);
    console.log(`Found ${vulnerablePackages.size} vulnerable packages\n`);
    
    // Get organization repositories
    console.log(`Fetching repositories from organization: ${org}...`);
    const repos = await getOrgRepos(org, token);
    console.log(`Found ${repos.length} repositories\n`);
    
    const results = [];
    const totalRepos = repos.length;
    let completedRepos = 0;
    
    // Scan each repository
    for (const repo of repos) {
        completedRepos++;
        console.log(`[${completedRepos}/${totalRepos}] Scanning ${repo.full_name}...`);
        
        try {
            // Get full repository tree in a single API call
            const tree = await getRepositoryTree(repo.owner.login, repo.name, token);
            console.log(`  Repository tree loaded (${tree.length} items)`);
            
            // Find all package.json files in the tree
            const packageJsonFiles = findPackageJsonInTree(tree, repo.owner.login, repo.name);
            
            if (packageJsonFiles.length > 0) {
                console.log(`  Found ${packageJsonFiles.length} package.json file(s)`);
            }
            
            for (const file of packageJsonFiles) {
                console.log(`  Checking ${file.path}...`);
                try {
                    const content = await getPackageJsonContent(file.owner, file.repo, file.path, token);
                    const matches = checkDependencies(content, vulnerablePackages);
                    
                    if (matches.length > 0) {
                        results.push({
                            repository: repo.full_name,
                            url: repo.html_url,
                            file: file.path,
                            matches: matches
                        });
                        console.log(`    ⚠️  Found ${matches.length} vulnerable package(s)!`);
                    }
                } catch (parseError) {
                    console.error(`    ⚠️  Failed to parse ${file.path}: ${parseError.message}`);
                    if (verboseMode) {
                        console.error(`    Details: ${parseError.stack}`);
                    }
                }
            }
        } catch (error) {
            console.error(`  Error: ${error.message}`);
        }
    }
    
    // Print results
    console.log('\n' + '='.repeat(80));
    console.log('SCAN RESULTS');
    console.log('='.repeat(80) + '\n');
    
    if (results.length === 0) {
        console.log('✅ No vulnerable packages found in any repository!');
    } else {
        console.log(`Found vulnerable packages in ${results.length} location(s):\n`);
        
        // Extract unique repository names
        const vulnerableRepos = [...new Set(results.map(r => r.repository))];
        
        results.forEach(result => {
            console.log(`Repository: ${result.repository}`);
            console.log(`URL: ${result.url}`);
            console.log(`File: ${result.file}`);
            console.log('Vulnerable packages:');
            result.matches.forEach(match => {
                console.log(`  - ${match.package}`);
                console.log(`    Installed: ${match.installedVersion}`);
                console.log(`    Vulnerable: ${match.vulnerableVersions}`);
            });
            console.log('');
        });
        
        // Save detailed results to JSON file
        const outputFile = path.join(__dirname, 'scan-results.json');
        fs.writeFileSync(outputFile, JSON.stringify(results, null, 2));
        console.log(`Detailed results saved to: ${outputFile}`);
        
        // Save vulnerable repository names to text file
        const repoListFile = path.join(__dirname, 'vulnerable-repos.txt');
        const repoListContent = vulnerableRepos.join('\n') + '\n';
        fs.writeFileSync(repoListFile, repoListContent);
        console.log(`Vulnerable repository list saved to: ${repoListFile}`);
        console.log(`Total vulnerable repositories: ${vulnerableRepos.length}`);
    }
}

// Run the scanner
scanRepositories().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
});
