# GitHub Repository Scanner for Vulnerable Packages

This script scans all your GitHub repositories recursively to find `package.json` files and checks if any packages match those listed in the CSV file.

## Prerequisites

- Node.js installed on your system
- A GitHub Personal Access Token

## Setup

### 1. Create a GitHub Personal Access Token

1. Go to GitHub Settings > Developer settings > Personal access tokens > Tokens (classic)
2. Click "Generate new token (classic)"
3. Give it a name (e.g., "Repo Scanner")
4. Select the following scopes:
   - `repo` 
     - `contents`: read
     - `metadata`: read
     ![alt text](token-permissions.png)
5. Click "Generate token"
6. **Copy the token** (you won't be able to see it again!)

### 2. Create Token File

Create a file named `token.txt` in the same directory as the script and paste your GitHub token in it:

```
your_token_here
```

**Important:** dont accidentally commit your token! (its in the gitignore)

## Usage

Run the scanner with your organization name and CSV file:

```bash
node scan-repos.js <organization-name> <csv-file> [-v]
```

Examples:
```bash
node scan-repos.js my-company vulnerabilities.csv
node scan-repos.js my-company shai-hulud-2-packages.csv -v
```

**Options:**
- `-v` - Enable verbose mode (shows API calls and rate limit info for each request)

The CSV file can be:
- A filename in the same directory as the script (e.g., `vulnerabilities.csv`)
- An absolute path (e.g., `C:\data\vulnerabilities.csv`)
- A relative path (e.g., `..\data\vulnerabilities.csv`)

## What It Does

1. **Loads vulnerable packages** from the specified CSV file
2. **Fetches all repositories from the specified organization**
3. **Shows progress** with completed/total repository count
4. **Gets complete repository tree** using Git Trees API (single API call per repo instead of recursive calls)
5. **Finds all package.json files** in the repository structure
6. **Downloads package.json files** using GitHub Contents API with authentication
7. **Checks dependencies** (dependencies, devDependencies, peerDependencies, optionalDependencies)
8. **Reports matches** and saves results to `scan-results.json`

## Output

The script will:
- Print progress to the console
- Show which repositories and files are being scanned
- Alert when vulnerable packages are found
- Save detailed results to `scan-results.json`
- Save list of vulnerable repository names to `vulnerable-repos.txt`

### Example Output

```
GitHub Repository Scanner for Vulnerable Packages

Loading vulnerable packages from Q:\git\scanner\shai-hulud-2-packages.csv...
Found 799 vulnerable packages

Fetching your GitHub repositories...
Found 25 repositories

[1/25] Scanning organization/repo-name...
  Repository tree loaded (1523 items)
  Found 3 package.json file(s)
  Checking package.json...
  Checking frontend/package.json...
  Checking backend/package.json...
    ⚠️  Found 2 vulnerable package(s)!

[2/25] Scanning organization/another-repo...
  Repository tree loaded (456 items)

...

[25/25] Scanning organization/last-repo...
  Repository tree loaded (89 items)

================================================================================
SCAN RESULTS
================================================================================

Found vulnerable packages in 1 location(s):

Repository: organization/repo-name
URL: https://github.com/organization/repo-name
File: package.json
Vulnerable packages:
  - @asyncapi/cli
    Installed: ^4.1.2
    Vulnerable: = 4.1.3 || = 4.1.2

Detailed results saved to: Q:\git\scanner\scan-results.json
Vulnerable repository list saved to: Q:\git\scanner\vulnerable-repos.txt
Total vulnerable repositories: 1
```

The `vulnerable-repos.txt` file will contain:
```
organization/repo-name
```

## Rate Limiting

GitHub API has rate limits:
- **Authenticated requests**: 5,000 requests per hour
- **Unauthenticated**: 60 requests per hour

The script:
- Uses your token for authentication to get the higher limit
- Automatically tracks remaining API requests
- **Verbose mode (-v):** Displays rate limit info and API calls with each request
- **Automatically waits** when approaching the rate limit (keeping a buffer of 10 requests)
- Shows wait time and reset time in your local timezone
- Resumes automatically after the rate limit resets

## Notes

- The script uses the Git Trees API to get complete repository structure in a single call per repo (much faster than recursive file browsing)
- **Robust JSON parsing** handles:
  - UTF-8 BOM (Byte Order Mark) characters
  - Line numbers from editor displays (e.g., `1.{`, `2.  "name"`)
  - Multiple JSON objects in one file (extracts first valid object)
  - Extra content after valid JSON
  - Trailing dots, commas, or whitespace
- The script may take several minutes to complete depending on the number of repositories
- Network errors are logged but won't stop the entire scan
- Empty repositories or repositories without a default branch will be skipped
- Malformed package.json files are logged and skipped (doesn't stop the scan)
