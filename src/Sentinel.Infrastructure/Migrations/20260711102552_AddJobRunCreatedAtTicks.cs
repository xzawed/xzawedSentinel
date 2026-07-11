using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Sentinel.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddJobRunCreatedAtTicks : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_JobRuns_CreatedAt",
                table: "JobRuns");

            migrationBuilder.AddColumn<long>(
                name: "CreatedAtTicks",
                table: "JobRuns",
                type: "INTEGER",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.CreateIndex(
                name: "IX_JobRuns_CreatedAtTicks",
                table: "JobRuns",
                column: "CreatedAtTicks");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_JobRuns_CreatedAtTicks",
                table: "JobRuns");

            migrationBuilder.DropColumn(
                name: "CreatedAtTicks",
                table: "JobRuns");

            migrationBuilder.CreateIndex(
                name: "IX_JobRuns_CreatedAt",
                table: "JobRuns",
                column: "CreatedAt");
        }
    }
}
